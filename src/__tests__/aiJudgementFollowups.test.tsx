import { render, screen } from '@testing-library/react';
import { describe, expect, test } from 'vitest';
import { runReview } from '../../evals/seriousness/harness';
import { VerificationSummaryCard } from '../components/rightpanel/VerificationSummaryCard';
import { createBlankCase, DEFAULT_REPORT_CONFIG } from '../data/seedCases';
import { KOR_CHECKLIST_LABELS } from '../domain/causalityScoring';
import { representativePair } from '../domain/gradeStatus';
import { severityRecordNotices } from '../domain/severityInference';
import { verifyTier1GuidelineAudit } from '../domain/verification/guidelineAudit';
import type { AdrCase, PairEval } from '../types/adr';
import type { ReviewVerificationSummary } from '../workspace/ai/reviewVerification';
import { applyReviewCausalityGuardrails } from '../workspace/ai/reviewCausalityGuard';
import { applyCaseCausalityFromFacts } from '../workspace/caseCausality';
import { kaersCopyWarnings } from '../workspace/kaersReportText';
import { buildPairEvalsForCase, pairKey, replaceAiPairEvals } from '../workspace/pairEvaluation';

/** AI 판단 보존의 후속 확인. 입력은 모두 합성이며 AI를 부르지 않는다. */
const PROBABLE = 'Probable (상당히 확실함)';
const CERTAIN = 'Certain (확실함)';
const suspect = (drug = '합성약 A', over: object = {}) => ({
  drug, kpicQuery: '', dose: '', doseNote: '', freq: '', interval: '', startDate: '2026-03-01', endDate: '', indication: '',
  meddraCode: '', action: '투여중지', rechallenge: '모름', lot: '', ...over,
});
const adr = (term = '발진', over: object = {}) => ({
  term, meddra: '', startDate: '2026-03-04', endDate: '', timeNote: '', outcome: '회복됨', sae: '비중대', action: '', ...over,
});
const doc = (over: Partial<AdrCase> = {}) => ({
  ...createBlankCase(), id: 'follow', isBlank: false, detail: '합성 기록.', adrRows: [adr()], suspectRows: [suspect()], ...over,
}) as AdrCase;
const ai = (over: object = {}) => ({
  term: '발진', drug: '합성약 A', who: CERTAIN, kor: '미평가', naranjo: '미평가', ctcae: '미평가', sae: '비중대', outcome: '', ...over,
});
const evaluate = (c: AdrCase, pairs: object[]) => buildPairEvalsForCase(c, 'clinical', replaceAiPairEvals(pairs as never));

describe('표의 행과 이름이 다른 AI 쌍', () => {
  test.each([
    ['이상반응 표기가 다름', doc({ adrRows: [adr('피부 발진')] }), ai(), '피부 발진', '합성약 A'],
    ['같은 약이 회차별 두 행', doc({ suspectRows: [suspect(), suspect('합성약 A', { startDate: '2026-04-01' })] }), ai(), '발진', '합성약 A'],
    ['함량이 다름', doc({ suspectRows: [suspect('합성약 A 50mg')] }), ai({ drug: '합성약 A 100mg' }), '발진', '합성약 A 100mg'],
    ['표에 없는 반응', doc(), ai({ term: '두통' }), '두통', '합성약 A'],
  ])('%s: AI 등급을 AI의 이름이나 유일한 행에 보이고 사례 등급으로 쓴다', async (_name, c, pair, term, drug) => {
    const pairs = await evaluate(c, [pair]);
    const judged = pairs.filter((p) => p.aiWho);
    expect(judged.map((p) => [p.term, p.drug, p.who])).toEqual([[term, drug, CERTAIN]]);
    const next = await applyCaseCausalityFromFacts(
      { ...c, evalSummary: { ...c.evalSummary, pairEvals: replaceAiPairEvals([pair] as never) } }, 'clinical', DEFAULT_REPORT_CONFIG,
    );
    expect(next.evalSummary.who).toBe(CERTAIN);
    expect([next.adrRows, next.suspectRows]).toEqual([c.adrRows, c.suspectRows]);
  });

  test('읽지 못하는 등급 표기도 규칙 등급으로 바꾸지 않는다', async () => {
    const c = doc();
    const next = await applyCaseCausalityFromFacts(
      { ...c, evalSummary: { ...c.evalSummary, pairEvals: replaceAiPairEvals([ai({ who: '확실' })] as never) } }, 'clinical', DEFAULT_REPORT_CONFIG,
    );
    expect(next.evalSummary.who).toBe('확실');
  });
});

describe('V5 중복 안내를 숨기는 범위', () => {
  const noticed = (over: Partial<PairEval> = {}): PairEval => ({
    id: 'p', term: '발진', drug: '합성약 A', who: PROBABLE, aiWho: PROBABLE, kor: '', naranjo: '', ctcae: '', sae: '비중대', outcome: '회복됨',
    gradeConflict: 'AI 등급 Probable 확인: 의심약을 계속 투여한 기록', ...over,
  });
  const caseWith = (opinion: string) => doc({
    opinion, adrRows: [adr('발진', { startDate: '2026-02-20' })],
    evalSummary: { ...createBlankCase().evalSummary, who: PROBABLE, pairEvals: [noticed()] },
  });
  const fatal = 'V5 치명 검증 오류가 남아 있습니다';

  test('KAERS: 같은 대표 쌍의 등급에서 온 치명 오류만 겹쳐 알리지 않고, 의견에서 온 것은 남긴다', () => {
    expect(kaersCopyWarnings(caseWith(''))).not.toContain(fatal);
    expect(kaersCopyWarnings(caseWith('WHO-UMC Probable로 판단한다.'))).toContain(fatal);
  });

  test('검증 카드: 같은 쌍·같은 AI 출처만 숨기고 다른 쌍·소유 불명·규칙 출처는 보인다', () => {
    const violation = (label: string, details: object) => ({ code: 'V5' as const, severity: 'error' as const, message: label, details: { kind: 'official_v5', ...details } });
    const summary = {
      caseId: 'follow', source: 'single', questions: [], repullHits: [], blockedRowKeys: [], causalityConflicts: [],
      violations: [
        violation('같은 쌍', { source: 'AI', pairKey: pairKey('발진', '합성약 A') }),
        violation('다른 쌍', { source: 'AI', pairKey: pairKey('두통', '합성약 B') }),
        violation('소유 불명', { source: 'AI' }),
        violation('규칙 출처', { source: '규칙', pairKey: pairKey('발진', '합성약 A') }),
      ],
    } as ReviewVerificationSummary;
    render(<VerificationSummaryCard summary={summary} curCase={caseWith('')} />);
    expect(screen.getByRole('region', { name: '검증 요약' })).toHaveTextContent(/3건/);
  });

  test.each([
    ['표 재투여 칸', { suspectRows: [{ rechallenge: '재투여함 - 이상사례 재발' }] }, 0],
    ['AI 한국형 7번', { aiPairs: [{ korItems: [{ label: KOR_CHECKLIST_LABELS[6], state: 'ok' as const, score: 3, note: '' }] }] }, 0],
    ['AI Naranjo 4번', { aiPairs: [{ naranjoItems: [{ label: '4. 재투여 시 재발', state: 'ok' as const, score: 2, note: '' }] }] }, 0],
    ['재발 근거 없음', { suspectRows: [{ rechallenge: '모름' }] }, 1],
  ])('재투여 미확인 Certain: %s', (_name, over, count) => {
    const facts = { temporalOk: true, temporalState: 'plausible_dated', dechallengeImproved: true, concomCanExplain: false, nonDrugExplain: false, rechallengeRecurred: null } as never;
    const audit = verifyTier1GuidelineAudit({ facts, ruleWho: PROBABLE, aiWho: CERTAIN, ...over });
    expect(audit.violations.filter((item) => item.details?.ruleKey === 'certain_unconfirmed')).toHaveLength(count);
  });
});

describe('있을 수 없는 AI 총점 요약', () => {
  test.each([
    ['7점 (상당히 확실함)', false], ['7점 (Probable)', false], ['99점 (Certain)', true], ['8점 (Definite)', true],
  ])('%s', async (kor, impossible) => {
    const [pair] = await evaluate(doc(), [ai({ who: PROBABLE, kor })]);
    expect(pair.kor).toBe(kor);
    expect(pair.gradeConflict?.includes('총점 표기') ?? false).toBe(impossible);
    const other = { ...pair, id: 'other', drug: '합성약 B', kor: '3점 (Possible)' };
    expect(representativePair([other, pair])?.id).toBe(impossible ? 'other' : pair.id);
    const warnings = kaersCopyWarnings(doc({ evalSummary: { ...createBlankCase().evalSummary, pairEvals: [pair] } }));
    expect(warnings.some((w) => w.includes('총점 표기'))).toBe(impossible);
  });
});

describe('중대성은 이 변경의 대상이 아니다', () => {
  test.each(['비중대', '중대 (입원/연장)', ''])('AI가 적은 중대성 %j와 중대성 안내를 그대로 둔다', async (sae) => {
    const source = '2026-03-01 합성약 A 시작. 2026-03-04 무과립구증 발생하여 입원, 합성약 A 중단함. ANC 300. 이후 회복됨.';
    const reply = { opinion: '합성 의견.', adrRows: [adr('발진', { sae })], suspectRows: [suspect()], concomRows: [], causality: { pairs: [ai({ who: PROBABLE, sae })] } };
    const result = await runReview(
      doc({ id: 'sae', detail: source, rawEmr: source, adrRows: [], suspectRows: [] }),
      async () => `\`\`\`adr-update\n${JSON.stringify(reply)}\n\`\`\``,
    );
    const final = result!.final;
    expect(final.adrRows.map((row) => row.sae)).toEqual([sae]);
    expect(final.evalSummary.pairEvals?.map((p) => p.sae)).toEqual([sae]);
    const warnings = new Set<string>();
    applyReviewCausalityGuardrails(final, final.evalSummary.pairEvals!, warnings);
    const notices = severityRecordNotices(final);
    if (sae === '비중대') expect(notices.length).toBeGreaterThan(0);
    for (const notice of notices) expect(warnings).toContain(notice);
  });
});
