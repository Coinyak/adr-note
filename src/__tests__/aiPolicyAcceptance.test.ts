import React from 'react';
import { render } from '@testing-library/react';
import { describe, expect, test, vi } from 'vitest';
import { createBlankCase, DEFAULT_REPORT_CONFIG } from '../data/seedCases';
import {
  AI_UNANSWERED_NOTE,
  KOR_CHECKLIST_LABELS,
  NARANJO_CHECKLIST_LABELS,
  isValidScaleSummary,
} from '../domain/causalityScoring';
import { indexEmrLocal } from '../domain/emrIndex/index';
import { representativePair } from '../domain/gradeStatus';
import { verifyFullTemporalGuard } from '../domain/verification/temporalGuard';
import * as tauriClinical from '../services/tauri/clinical';
import type { AdrCase, AdrRow, CausalityChecklistItem, EditQuestionItem, PairEval, SuspectRow } from '../types/adr';
import { VerificationSummaryCard } from '../components/rightpanel/VerificationSummaryCard';
import { applyCaseCausalityFromFacts } from '../workspace/caseCausality';
import { kaersCopyWarnings } from '../workspace/kaersReportText';
import { runLongEmrPipeline } from '../workspace/ai/longEmrPipeline';
import { buildPairEvalsForCase, replaceAiPairEvals } from '../workspace/pairEvaluation';
import { dropUnsupportedScores } from '../workspace/reviewResult';
import { parseAdrUpdateResponse } from '../domain/adrUpdate';

const makeSuspect = (over: Partial<SuspectRow> = {}): SuspectRow => ({
  drug: '합성약 A', kpicQuery: '', dose: '10mg', doseNote: '', freq: '', interval: '',
  startDate: '2026-01-05', endDate: '', indication: '', meddraCode: '',
  action: '투여중지', rechallenge: '모름', lot: '', ...over,
});

const makeAdr = (over: Partial<AdrRow> = {}): AdrRow => ({
  term: '설사', meddra: '', startDate: '2026-01-07', endDate: '', timeNote: '',
  outcome: '회복됨', sae: '비중대', action: '', ...over,
});

const makeChecklist = (labels: readonly string[], scores: number[]): CausalityChecklistItem[] =>
  labels.map((label, idx) => ({
    label,
    state: scores[idx] > 0 ? 'ok' : scores[idx] < 0 ? 'no' : 'na',
    score: scores[idx] ?? 0,
    note: `AI-${idx + 1}`,
  }));

const baseKor = () => makeChecklist(KOR_CHECKLIST_LABELS, [3, 3, 0, 2, 1, 0, 0, 0]);
const baseNaranjo = () => makeChecklist(NARANJO_CHECKLIST_LABELS, [0, 2, 1, 0, 2, 0, 0, 0, 0, 0]);

const makeAiPair = (over: Partial<PairEval> = {}): PairEval => ({
  id: 'ai_1', term: '설사', drug: '합성약 A',
  who: 'Probable (상당히 확실함)', kor: '9점 (Probable)', naranjo: '5점 (Probable)',
  ctcae: 'CTCAE G1 · 비중대', sae: '비중대', outcome: '회복됨',
  korItems: baseKor(), naranjoItems: baseNaranjo(), ...over,
});

const makeCase = (over: Partial<AdrCase> = {}): AdrCase => ({
  ...createBlankCase(), id: 'synth_acceptance', isBlank: false,
  detail: '', rawEmr: '', suspectRows: [makeSuspect()], adrRows: [makeAdr()], ...over,
});

const answerQuestion = (
  slot: 'dechallenge' | 'rechallenge' | 'alternative_cause',
  value: 'yes' | 'no' | 'disease',
): EditQuestionItem => ({
  id: `q_${slot}_${value}`, question: `${slot}?`, slot, status: 'answered',
  targetDrug: '합성약 A', targetAdr: '설사', selectedOption: value,
  answerValue: { kind: slot, value } as EditQuestionItem['answerValue'],
  options: [{ label: value, value, structuredValue: { kind: slot, value } as EditQuestionItem['answerValue'] }],
});

describe('합성 인수 테스트 1~10: P1·P2·표 역전·같은 날 보호', () => {
  test('#1 패혈증 진행 아니라고 회신 또는 본원 처방 없음: 9/5 Probable 차단·안내·수리 0', async () => {
    for (const detail of ['패혈증 진행은 아니라고 회신됨.', '본원 처방 기록 없음.']) {
      const c = makeCase({ detail, rawEmr: detail });
      const [pair] = await buildPairEvalsForCase(c, 'clinical', [makeAiPair()]);
      expect([pair.kor, pair.naranjo, pair.who, pair.whoBlocked, pair.gradeConflict]).toEqual([
        '9점 (Probable)', '5점 (Probable)', 'Probable (상당히 확실함)', undefined, undefined,
      ]);
      expect(kaersCopyWarnings({ ...c, evalSummary: { ...c.evalSummary, who: pair.who, pairEvals: [pair] } })
        .filter((w) => !w.includes('표에 원문 대조가 필요한 수치가 있습니다'))).toEqual([]);
    }
  });

  test('#2~#3 미회복+회복 문구 4종 및 Possible+K2 +3은 보존+gradeConflict+KAERS 확인 안내만 남긴다', async () => {
    for (const phrase of ['호전됨', '소실됨', '옅어짐', '절반으로 줄었다']) {
      const c = makeCase({ detail: `중단 후 ${phrase}.`, adrRows: [makeAdr({ outcome: '회복되지 않음' })] });
      const [pair] = await buildPairEvalsForCase(c, 'clinical', [makeAiPair({ outcome: '회복되지 않음' })]);
      expect([pair.kor, pair.naranjo, pair.who, pair.whoBlocked]).toEqual([
        '9점 (Probable)', '5점 (Probable)', 'Probable (상당히 확실함)', undefined,
      ]);
      expect(pair.gradeConflict).toContain('표 결과(미회복)와 AI 호전 점수 충돌');
      const warnings = kaersCopyWarnings({ ...c, evalSummary: { ...c.evalSummary, who: pair.who, pairEvals: [pair] } });
      expect(warnings).toHaveLength(1);
      expect(warnings[0]).toContain('척도·표 확인');
    }
    const possCase = makeCase({ adrRows: [makeAdr({ outcome: '회복되지 않음' })] });
    const [poss] = await buildPairEvalsForCase(possCase, 'clinical', [
      makeAiPair({ who: 'Possible (가능함)', outcome: '회복되지 않음' }),
    ]);
    expect(poss.korItems?.[1].score).toBe(3);
    expect(poss.gradeConflict).toContain('표 결과(미회복)와 AI 호전 점수 충돌');
  });

  test('#4~#6 평가자 답변(호전 없음·질환 원인·재투여 재발) 우선 및 V5 수리 0', async () => {
    const noCase = makeCase({ editQuestionItems: [answerQuestion('dechallenge', 'no')] });
    const [noPair] = await buildPairEvalsForCase(noCase, 'clinical', [makeAiPair()]);
    expect([noPair.kor, noPair.naranjo, noPair.who]).toEqual(['4점 (Possible)', '4점 (Possible)', 'Possible (가능함)']);
    expect(kaersCopyWarnings({ ...noCase, evalSummary: { ...noCase.evalSummary, who: noPair.who, pairEvals: [noPair] } })
      .some((w) => w.includes('WHO-UMC 등급을 확인할 쌍'))).toBe(true);

    const altCase = makeCase({ editQuestionItems: [answerQuestion('alternative_cause', 'disease')] });
    const [altPair] = await buildPairEvalsForCase(altCase, 'clinical', [makeAiPair()]);
    expect([altPair.kor, altPair.naranjo, altPair.who]).toEqual(['7점 (Probable)', '2점 (Possible)', 'Possible (가능함)']);

    const certCase = makeCase({ editQuestionItems: [answerQuestion('rechallenge', 'yes')] });
    const certKor = makeChecklist(KOR_CHECKLIST_LABELS, [3, 3, 0, 2, 1, 0, 3, 0]);
    const certNar = makeChecklist(NARANJO_CHECKLIST_LABELS, [0, 2, 1, 2, 2, 0, 0, 0, 0, 0]);
    const [certPair] = await buildPairEvalsForCase(certCase, 'clinical', [
      makeAiPair({ who: 'Certain (확실함)', korItems: certKor, naranjoItems: certNar }),
    ]);
    expect([certPair.kor, certPair.naranjo, certPair.who, certPair.whoBlocked]).toEqual([
      '12점 (Certain)', '7점 (Probable)', 'Certain (확실함)', undefined,
    ]);
  });

  test('#7~#10 정순 -3/-1 유지+안내, 역전+전언 3/2 Unlikely, 저장·재열람 후 12/28 복원, 무관 혈압약 역전 탐지', async () => {
    const forward = makeCase();
    const [negKeep] = await buildPairEvalsForCase(forward, 'clinical', [
      makeAiPair({
        who: 'Unlikely (가능성 적음)',
        korItems: makeChecklist(KOR_CHECKLIST_LABELS, [-3, 3, 0, 2, 1, 0, 0, 0]),
        naranjoItems: makeChecklist(NARANJO_CHECKLIST_LABELS, [0, -1, 1, 0, 2, 0, 0, 0, 0, 0]),
      }),
    ]);
    expect(negKeep.who).toBe('Unlikely (가능성 적음)');
    expect([negKeep.korItems?.[0].score, negKeep.naranjoItems?.[1].score]).toEqual([-3, -1]);
    expect(negKeep.gradeConflict).toContain('표 날짜(정순)와 AI 시간 역전 점수 충돌');

    // #8 역전(1/5 > 1/3) + 전언 -> 3/2 Unlikely, #9 저장/재열람 후 12/28 수정 -> 9/5 Probable 복원.
    const incoming = replaceAiPairEvals([makeAiPair()]);
    const revCase = makeCase({
      detail: '본원 처방 기록 없음. 환자 구두 진술.',
      adrRows: [makeAdr({ startDate: '2026-01-03' })],
    });
    const [revPair] = await buildPairEvalsForCase(revCase, 'clinical', incoming);
    expect([revPair.kor, revPair.naranjo, revPair.who, revPair.whoBlocked]).toEqual([
      '3점 (Possible)', '2점 (Possible)', 'Unlikely (가능성 적음)', true,
    ]);
    const reopened = JSON.parse(JSON.stringify({
      ...revCase,
      suspectRows: [makeSuspect({ startDate: '2025-12-28' })],
      evalSummary: { ...revCase.evalSummary, pairEvals: [revPair] },
    })) as AdrCase;
    const [restored] = await buildPairEvalsForCase(reopened, 'clinical', reopened.evalSummary.pairEvals);
    expect([restored.kor, restored.naranjo, restored.who, restored.whoBlocked]).toEqual([
      '9점 (Probable)', '5점 (Probable)', 'Probable (상당히 확실함)', undefined,
    ]);

    // #10 같은 날 14:00 투여 vs 09:00 발현 + 무관 혈압약 선행 노출 문장은 역전을 그대로 탐지.
    const sameDay = makeCase({
      detail: '과거 혈압약 C 복용력 있음.',
      suspectRows: [makeSuspect({ startDate: '2026-01-05', startTime: '14:00' })],
      adrRows: [makeAdr({ startDate: '2026-01-05', timeNote: '09:00' })],
    });
    const [sameDayPair] = await buildPairEvalsForCase(sameDay, 'clinical', [makeAiPair()]);
    expect(sameDayPair.who).toBe('Unlikely (가능성 적음)');
    expect(sameDayPair.whoBlocked).toBe(true);
    const v2 = verifyFullTemporalGuard({ adrRows: sameDay.adrRows, suspectRows: sameDay.suspectRows });
    expect(v2.questions[0]?.options[0]).toEqual({
      label: '투여 시작일 수정 (선행 투여 시 첫 투여일로 수정)',
      value: '투여 시작일 수정',
    });
  });
});

describe('합성 인수 테스트 11~17 + B1·B2·B3·KAERS·검증 카드', () => {
  test('#11 규칙 전용 재평가, #12 Naranjo 누락/요약만 보존, 대표 미평가 -99, 개별 미응답 0/안내', async () => {
    vi.spyOn(tauriClinical, 'evaluateCausalitySafe').mockResolvedValue(null);
    const ruleCase = makeCase({ detail: '', adrRows: [makeAdr({ outcome: '알 수 없음' })] });
    const [rulePair] = await buildPairEvalsForCase(ruleCase, 'clinical', [{
      id: 'r1', term: '설사', drug: '합성약 A', who: 'Possible (가능함)',
      kor: '6점 (Probable)', naranjo: '3점 (Possible)', ctcae: '', sae: '비중대', outcome: '알 수 없음', source: 'rule',
    }]);
    expect([rulePair.source, rulePair.kor, rulePair.naranjo]).toEqual(['rule', '3점 (Possible)', '2점 (Possible)']);

    // recomputePairs: true는 저장된 AI 원답을 부활시키지 않는다.
    const cleared = await applyCaseCausalityFromFacts({
      ...ruleCase,
      evalSummary: { ...ruleCase.evalSummary, pairEvals: replaceAiPairEvals([makeAiPair()]) },
    }, 'clinical', DEFAULT_REPORT_CONFIG, undefined, { recomputePairs: true });
    expect(cleared.evalSummary.pairEvals?.[0].source).toBe('rule');
    expect(cleared.evalSummary.pairEvals?.[0].aiKorItems).toBeUndefined();

    // #12 Naranjo 전체 누락 -> 미평가·빈 목록, 요약만 5점 -> 유지(dropUnsupportedScores 통과).
    expect(isValidScaleSummary('5점 (Probable)', 'naranjo')).toBe(true);
    expect(isValidScaleSummary('99점 (Definite)', 'naranjo')).toBe(false);
    const parsedSummaryOnly = parseAdrUpdateResponse('```adr-update\n' + JSON.stringify({
      causality: { pairs: [{ term: '설사', drug: '합성약 A', who: 'Probable (상당히 확실함)', kor: '9점 (Probable)', naranjo: '5점 (Probable)' }] },
    }) + '\n```');
    expect(parsedSummaryOnly.ok).toBe(true);
    if (parsedSummaryOnly.ok) {
      expect(dropUnsupportedScores(parsedSummaryOnly.data).causality?.pairs?.[0].naranjo).toBe('5점 (Probable)');
    }
    const [omittedN] = await buildPairEvalsForCase(makeCase(), 'clinical', [
      makeAiPair({ naranjo: '미평가', naranjoItems: [] }),
    ]);
    expect([omittedN.naranjo, omittedN.naranjoItems]).toEqual(['미평가', undefined]);
    expect(omittedN.gradeConflict).toContain('Naranjo 척도 미응답');
    expect(representativePair([omittedN, makeAiPair({ id: 'p2', drug: '합성약 B', who: 'Probable (상당히 확실함)', naranjo: '5점 (Probable)' })])?.id).toBe('p2');

    // 개별 문항 누락 -> AI 미응답(0) + 개수 안내.
    const partialKor = baseKor().slice(0, 6);
    const [partial] = await buildPairEvalsForCase(makeCase(), 'clinical', [makeAiPair({ korItems: partialKor })]);
    expect(partial.korItems?.[6]).toMatchObject({ score: 0, state: 'na', note: AI_UNANSWERED_NOTE });
    expect(partial.gradeConflict).toContain('한국형 개별 문항 미응답 2건');
  });

  test('#13~#15 B2 단일쌍 V5 자기모순 수리·누락 비수리·비등급 수리 aiWho/aiPairs 무시', async () => {
    // #13~#15: V5 자기모순 수리 프롬프트는 원래 causality를 포함하고, 비등급 수리는 제외한다.
    const seenPrompts: string[] = [];
    const runCase = async (opts: { raw: string; pairs: unknown[]; opinion: string; repairReply?: string }) => {
      const doc = indexEmrLocal(opts.raw, 'b2_case');
      const spanId = doc.spans[0].spanId;
      let repairCalls = 0;
      const out = await runLongEmrPipeline({
        rawEmr: opts.raw, caseId: 'b2_case', reportConfig: DEFAULT_REPORT_CONFIG,
        doc, spans: doc.spans, annotations: doc.annotations, skipLiterature: true, enableChunkMap: false,
        callAi: async (prompt, { stage }) => {
          if (stage === 'extract') {
            return JSON.stringify({
              adrRows: [makeAdr({ startDate: '2026-01-07', evidenceSpans: [{ spanId, quote: '설사 발생' }] })],
              suspectRows: [makeSuspect({ startDate: opts.raw.includes('2026-01-10') ? '2026-01-10' : '2026-01-05', evidenceSpans: [{ spanId, quote: '합성약 A 10mg' }] })],
              concomRows: [], pairEvals: [{ term: '설사', drug: '합성약 A' }],
            });
          }
          if (stage === 'repair') {
            repairCalls += 1;
            seenPrompts.push(prompt);
            return opts.repairReply ?? JSON.stringify({ opinion: opts.opinion });
          }
          return JSON.stringify({ opinion: opts.opinion, causality: { pairs: opts.pairs } });
        },
      });
      return { out, repairCalls };
    };
    const rawOk = '2026-01-05 합성약 A 10mg 투여 후 2026-01-07 설사 발생.';
    // #13 pairs에만 Certain + K7,K8 모두 0 -> 수리 1; K8 누락 -> 수리 0.
    const bothZero = await runCase({
      raw: rawOk, opinion: 'WHO-UMC Certain으로 판단함.',
      pairs: [{ term: '설사', drug: '합성약 A', who: 'Certain (확실함)', korItems: makeChecklist(KOR_CHECKLIST_LABELS, [3, 3, 0, 2, 1, 0, 0, 0]) }],
      repairReply: JSON.stringify({ opinion: 'WHO-UMC Probable로 판단함.', causality: { who: 'Probable (상당히 확실함)', pairs: [{ term: '설사', drug: '합성약 A', who: 'Probable (상당히 확실함)', korItems: makeChecklist(KOR_CHECKLIST_LABELS, [3, 3, 0, 2, 1, 0, 0, 0]) }] } }),
    });
    expect(bothZero.repairCalls).toBe(1);
    expect(seenPrompts[seenPrompts.length - 1]).toContain('"pairs":[{"term":"설사"');
    expect(seenPrompts[seenPrompts.length - 1]).not.toContain('"causality"');
    const missingK8 = await runCase({
      raw: rawOk, opinion: 'WHO-UMC Certain으로 판단함.',
      pairs: [{ term: '설사', drug: '합성약 A', who: 'Certain (확실함)', korItems: makeChecklist(KOR_CHECKLIST_LABELS, [3, 3, 0, 2, 1, 0, 0, 0]).slice(0, 7) }],
    });
    expect(missingK8.repairCalls).toBe(0);
    expect(missingK8.out.violations.some((v) => v.code === 'V5' && v.severity === 'error')).toBe(true);

    // #14 AI K5=-1 Probable -> 수리 1.
    const k5Self = await runCase({
      raw: rawOk, opinion: 'WHO-UMC Probable로 판단함.',
      pairs: [{ term: '설사', drug: '합성약 A', who: 'Probable (상당히 확실함)', korItems: makeChecklist(KOR_CHECKLIST_LABELS, [3, 3, 0, 2, -1, 0, 0, 0]) }],
      repairReply: JSON.stringify({ opinion: 'WHO-UMC Possible로 판단함.', causality: { who: 'Possible (가능함)', pairs: [{ term: '설사', drug: '합성약 A', who: 'Possible (가능함)', korItems: makeChecklist(KOR_CHECKLIST_LABELS, [3, 3, 0, 2, -1, 0, 0, 0]) }] } }),
    });
    expect(k5Self.repairCalls).toBe(1);

    // #15 V3 수치 위반은 AI에게 재시도(국소 수리)하지 않고 원문 의견을 보존하며 위반으로 보고한다.
    const rawRev = '2026-01-10 합성약 A 10mg 투여 후 2026-01-07 설사 발생. CK 100 U/L.';
    const origPairs = [{ term: '설사', drug: '합성약 A', who: 'Probable (상당히 확실함)', korItems: baseKor() }];
    const numericRepair = await runCase({
      raw: rawRev, opinion: 'CK 999 U/L이며 WHO-UMC Probable로 판단함.',
      pairs: origPairs,
      repairReply: JSON.stringify({ opinion: 'CK 100 U/L이며 WHO-UMC Probable로 판단함.', causality: { who: 'Unlikely (가능성 적음)', pairs: [{ term: '설사', drug: '합성약 A', who: 'Unlikely (가능성 적음)' }] } }),
    });
    expect(numericRepair.repairCalls).toBe(0);
    expect(numericRepair.out.opinion).toContain('CK 999 U/L');
    expect(numericRepair.out.violations.some((v) => v.code === 'V3' && v.severity === 'error')).toBe(true);
    expect(numericRepair.out.aiPairs?.[0].who).toBe('Probable (상당히 확실함)');
  });

  test('#16 두 약 중 하나만 역전 차단, #17 KAERS 수동 Possible+의견 Certain 확인 안내 및 검증 카드 점 색', async () => {
    const twoDrug = makeCase({
      suspectRows: [
        makeSuspect({ drug: '합성약 A', startDate: '2026-01-10' }),
        makeSuspect({ drug: '합성약 B', startDate: '2026-01-01' }),
      ],
      adrRows: [makeAdr({ term: '발진', startDate: '2026-01-05' })],
    });
    const results = await buildPairEvalsForCase(twoDrug, 'clinical', [
      makeAiPair({ id: 'pa', term: '발진', drug: '합성약 A' }),
      makeAiPair({ id: 'pb', term: '발진', drug: '합성약 B' }),
    ]);
    expect(results.find((p) => p.drug === '합성약 A')?.whoBlocked).toBe(true);
    expect(results.find((p) => p.drug === '합성약 B')?.whoBlocked).toBeUndefined();

    // #17 재열람 문서의 gradeConflict 및 수동 Possible + 의견 'Certain으로 판단함' 안내(치명 X).
    const kaersCase = makeCase({
      opinion: '임상적으로 Certain으로 판단함.',
      evalSummary: {
        ...createBlankCase().evalSummary,
        who: 'Possible (가능함)',
        whoLockedFor: '합성약 A::설사',
        pairEvals: [makeAiPair({ who: 'Possible (가능함)', whoLocked: true, gradeConflict: undefined })],
      },
    });
    const warnings = kaersCopyWarnings(kaersCase);
    expect(warnings).toContain('검토의견의 WHO-UMC 등급이 평가표 등급과 다릅니다');
    expect(warnings).not.toContain('V5 치명 검증 오류가 남아 있습니다');

    // VerificationSummaryCard: 확인 사항(경고) 있으면 점 색은 amber(초록 금지), summary 없어도 gradeConflict 노출.
    const { container } = render(React.createElement(VerificationSummaryCard, {
      summary: {
        caseId: 'c1', source: 'single', comparisonCards: [], questions: [], repullHits: [],
        blockedRowKeys: [], causalityConflicts: [],
        violations: [{ code: 'V2', severity: 'warning', message: '시간 확인 필요' }],
      } as never,
    }));
    expect(container.querySelector('.dot-ind')?.className).toContain('amber');
    expect(container.querySelector('.dot-ind')?.className).not.toContain('green');

    // 미응답 척도 + 수동 잠금 합계가 저장/재열람 후 aiKor로 재유입되지 않고 WHO 잠금 상태에서도 노출된다.
    const lockedOnlyKor = [{ label: KOR_CHECKLIST_LABELS[0], state: 'ok' as const, score: 3, note: '수동 잠금', locked: true }];
    const omittedWithLock = replaceAiPairEvals([makeAiPair({ kor: '미평가', korItems: [] })], [
      makeAiPair({ kor: '3점 (Possible)', korItems: lockedOnlyKor, whoLocked: true }),
    ]);
    const [evaluatedLock] = await buildPairEvalsForCase(makeCase(), 'clinical', omittedWithLock);
    expect(evaluatedLock.aiKor).toBe('미평가');
    expect(evaluatedLock.kor).toBe('3점 (Possible)');
    const reopenedLock = JSON.parse(JSON.stringify(evaluatedLock)) as PairEval;
    const [reevaluatedLock] = await buildPairEvalsForCase(makeCase(), 'clinical', [reopenedLock]);
    expect(reevaluatedLock.aiKor).toBe('미평가');
    expect(reevaluatedLock.scaleConflict).toContain('한국형 척도 미응답');
    expect(reevaluatedLock.gradeConflict).toContain('한국형 척도 미응답');
    const lockedCase = makeCase({ evalSummary: { ...createBlankCase().evalSummary, pairEvals: [reevaluatedLock] } });
    const lockedWarnings = kaersCopyWarnings(lockedCase);
    expect(lockedWarnings.some((w) => w.includes('WHO-UMC 등급을 확인할 쌍'))).toBe(false);
    expect(lockedWarnings.some((w) => w.includes('한국형 척도 미응답'))).toBe(true);
    const lockCard = render(React.createElement(VerificationSummaryCard, { summary: null, curCase: lockedCase }));
    expect(lockCard.container.textContent).toContain('한국형 척도 미응답');
    expect(lockCard.container.querySelector('.dot-ind')?.className).toContain('amber');

    // 같은 날 역전은 무관 본문 '악화 시 내원'으로 취소되지 않는다.
    const unrelatedWorsen = makeCase({
      detail: '악화 시 내원 안내함.',
      suspectRows: [makeSuspect({ startDate: '2026-01-05', startTime: '14:00' })],
      adrRows: [makeAdr({ startDate: '2026-01-05', timeNote: '09:00' })],
    });
    const [revUnrelated] = await buildPairEvalsForCase(unrelatedWorsen, 'clinical', [makeAiPair()]);
    expect(revUnrelated.whoBlocked).toBe(true);
    expect(revUnrelated.who).toBe('Unlikely (가능성 적음)');
  });
});
