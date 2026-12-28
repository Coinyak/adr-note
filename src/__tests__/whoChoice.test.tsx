import { fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { runReview } from '../../evals/seriousness/harness';
import { App } from '../App';
import { createBlankCase, DEFAULT_REPORT_CONFIG } from '../data/seedCases';
import * as tauriClinical from '../services/tauri/clinical';
import * as tauriLiterature from '../services/tauri/literature';
import * as tauriSave from '../services/tauri/save';
import { PairEvalGroups } from '../components/rightpanel/PairEvalGroups';
import { gradeStatusLabel, representativeNote } from '../domain/gradeStatus';
import type { AdrCase, AdrRow, PairEval, SuspectRow } from '../types/adr';
import { buildStepBContext } from '../utils/promptStages';
import { applyCaseCausalityFromFacts } from '../workspace/caseCausality';
import { buildKaersReportText, kaersCopyWarnings } from '../workspace/kaersReportText';
import { applyEvalSummaryPatch, CASE_GRADE, choosePairWho } from '../workspace/whoChoice';
import { installWorkspaceTestHooks } from './support/workspaceTestHarness';

installWorkspaceTestHooks();
afterEach(() => { vi.restoreAllMocks(); });

const PROBABLE = 'Probable (상당히 확실함)';
const POSSIBLE = 'Possible (가능함)';
const CONDITIONAL = 'Conditional (평가곤란)';
const SUSPECT: SuspectRow = { drug: '합성약 A', kpicQuery: '', dose: '1', doseNote: '10mg', freq: '1', interval: '1', startDate: '2026-09-01', endDate: '', indication: '', meddraCode: '', action: '용량감소', rechallenge: '재투여하지 않음', lot: '' };
const ADR: AdrRow = { term: '말초부종', meddra: '', startDate: '', endDate: '', timeNote: '', outcome: '회복됨', sae: '비중대', action: '' };
const SOURCE = '외래기록 2026.09.01\n합성약 A 10mg 처방.\n외래기록 2026.09.29\n2주 전부터 발목이 붓는다고 함. 합성약 A 5mg으로 처방.\n외래기록 2026.10.13\n부종 거의 없어짐.';

const doc = (over: Partial<AdrCase> = {}): AdrCase => ({ ...createBlankCase(), id: 'who_choice_synth', isBlank: false, detail: SOURCE, rawEmr: SOURCE, ...over });
const reply = (who: string, over: { adr?: Partial<AdrRow>; suspect?: Partial<SuspectRow> } = {}) => `\`\`\`adr-update\n${JSON.stringify({
  edits: [], questions: [], concomRows: [], adrRows: [{ ...ADR, ...over.adr }], suspectRows: [{ ...SUSPECT, ...over.suspect }],
  opinion: `합성약 A 감량 후 부종이 호전되었다. WHO-UMC ${who}로 판단한다.`,
  causality: { who, pairs: [{ term: ADR.term, drug: over.suspect?.drug ?? SUSPECT.drug, who }] },
})}\n\`\`\``;
async function review(working: AdrCase, who: string, over?: Parameters<typeof reply>[1]) {
  const result = await runReview(working, async () => reply(who, over));
  if (!result) throw new Error('답변을 읽지 못했습니다.');
  return result;
}
const recalculate = (c: AdrCase, opts?: { recomputePairs?: boolean }) => applyCaseCausalityFromFacts(c, 'clinical', DEFAULT_REPORT_CONFIG, undefined, opts);

describe('AI 등급과 규칙 등급', () => {
  test('발현일을 찾지 못했다는 이유로 AI 등급을 바꾸거나 알리지 않고, 규칙 등급은 비교용으로만 남긴다', async () => {
    const { final, violations } = await review(doc(), PROBABLE);
    expect(final.evalSummary.who).toBe(PROBABLE);
    expect(final.evalSummary.pairEvals?.[0]).toMatchObject({ who: PROBABLE, aiWho: PROBABLE, ruleWho: CONDITIONAL });
    expect(final.evalSummary.pairEvals?.[0].gradeConflict).toBeUndefined();
    expect(violations.filter((item) => item.code === 'V5')).toEqual([]);
  });

  test('날짜로 확인된 시간 역전과 어긋나도 AI 등급을 두고 확인 안내만 붙인다', async () => {
    const { final } = await review(doc(), PROBABLE, { adr: { startDate: '2026-08-20' } });
    expect(final.evalSummary.pairEvals?.[0]).toMatchObject({ who: PROBABLE, aiWho: PROBABLE, ruleWho: 'Unlikely (가능성 적음)', gradeConflict: expect.stringContaining('투약 전에') });
  });

  test('긴 원문의 의견을 요청할 때 규칙 등급을 미리 알려 주지 않는다', () => {
    expect(buildStepBContext({})).not.toMatch(/WHO-UMC|한국형|Naranjo|규칙/);
  });
});

describe('평가자가 고른 등급', () => {
  test('쌍별 비교에서 고른 등급은 재계산과 재리뷰 뒤에도 남고, 풀면 자동 판정으로 돌아간다', async () => {
    const { final } = await review(doc(), PROBABLE);
    const pair = final.evalSummary.pairEvals![0];
    const chosen = choosePairWho(final, pair.id, pair.ruleWho!);
    for (const next of [await recalculate(chosen), await recalculate(chosen, { recomputePairs: true }), (await review(chosen, PROBABLE)).final]) {
      expect(next.evalSummary.who).toBe(CONDITIONAL);
      expect(next.evalSummary.pairEvals?.[0]).toMatchObject({ who: CONDITIONAL, whoLocked: true });
    }
    const again = (await review(chosen, PROBABLE)).final;
    expect(again.evalSummary.pairEvals?.[0].aiWho).toBe(PROBABLE);
    const released = choosePairWho(again, again.evalSummary.pairEvals![0].id, null);
    expect(released.evalSummary.who).toBe(PROBABLE);
    expect((await recalculate(released)).evalSummary.who).toBe(PROBABLE);
  });

  test('평가 창에서 고른 등급도 남고, 초기 판정 복원으로 풀린다', async () => {
    const { final } = await review(doc(), PROBABLE);
    const chosen = applyEvalSummaryPatch(final, { who: POSSIBLE });
    const next = (await review(chosen, PROBABLE)).final;
    expect(next.evalSummary.who).toBe(POSSIBLE);
    expect(next.evalSummary.pairEvals?.[0]).toMatchObject({ who: POSSIBLE, whoLocked: true });
    expect(applyEvalSummaryPatch(next, { whoLockedFor: undefined, whoChecks: undefined }).evalSummary.who).toBe(PROBABLE);
  });

  test('의심약이 바뀌면 이전 약에 고른 등급을 이어 쓰지 않는다', async () => {
    const { final } = await review(doc(), PROBABLE);
    const chosen = applyEvalSummaryPatch(final, { who: POSSIBLE });
    const next = (await review({ ...chosen, suspectRows: [] }, PROBABLE, { suspect: { drug: '합성약 B' } })).final;
    expect(next.evalSummary.who).toBe(PROBABLE);
    expect(next.evalSummary.whoLockedFor).toBeUndefined();
  });

  test('KAERS 복사에는 고른 등급이 들어가고 해결된 안내는 빠진다', async () => {
    const { final } = await review(doc(), PROBABLE, { suspect: { action: '용량변경없음' } });
    // 앱의 안내는 제출할 글에 섞지 않고 복사 전 경고로 알린다.
    expect(buildKaersReportText(final).allText).not.toContain('AI 등급 Probable 확인');
    expect(kaersCopyWarnings(final).join()).toContain('WHO-UMC 등급을 확인할 쌍이 있습니다(말초부종)');
    const chosen = choosePairWho(final, final.evalSummary.pairEvals![0].id, CONDITIONAL);
    const text = buildKaersReportText(chosen).allText;
    expect(text).toContain(`WHO-UMC: ${CONDITIONAL}`);
    expect(text).toContain(`WHO-UMC ${CONDITIONAL}`);
    const afterChoice = kaersCopyWarnings(chosen).join();
    expect(afterChoice).not.toContain('WHO-UMC 등급을 확인할 쌍');
    expect(afterChoice).toContain('검토의견의 WHO-UMC 등급이 평가표 등급과 다릅니다');
    const aligned = { ...chosen, opinion: `WHO-UMC ${CONDITIONAL}로 판단한다.` };
    expect(kaersCopyWarnings(aligned).join()).not.toContain('WHO-UMC');
  });

  test('평가 방식을 바꿔도 AI 등급이 규칙 등급으로 바뀌지 않는다', async () => {
    const { final } = await review(doc(), PROBABLE);
    const strict = await applyCaseCausalityFromFacts(final, 'strict', DEFAULT_REPORT_CONFIG);
    expect(strict.evalSummary.pairEvals?.[0]).toMatchObject({ who: PROBABLE, aiWho: PROBABLE, ruleWho: CONDITIONAL });
  });

  describe('쌍이 여럿일 때', () => {
    const pair = (term: string, who: string, source: 'ai' | 'rule' = 'ai'): PairEval => ({ id: term, term, drug: '합성약 A', who, ruleWho: who, ...(source === 'ai' ? { aiWho: who } : {}), kor: '4점 (Possible)', naranjo: '4점 (Possible)', ctcae: '', sae: '비중대', outcome: '회복됨', source });
    const two = (source: 'ai' | 'rule' = 'ai') => { const c = doc(); return { ...c, opinion: `WHO-UMC ${PROBABLE}로 판단한다.`, evalSummary: { ...c.evalSummary, who: PROBABLE, pairEvals: [pair('발진', PROBABLE, source), pair('구역', POSSIBLE, source)] } }; };

    test('대표 등급이 어느 쌍의 것인지 화면과 KAERS 복사에 함께 적는다', () => {
      expect(representativeNote(two().evalSummary.pairEvals)).toBe('가장 높은 쌍(합성약 A — 발진) 기준');
      expect(representativeNote([pair('발진', PROBABLE)])).toBe('');
      const text = buildKaersReportText({ ...two(), suspectRows: [SUSPECT], adrRows: [{ ...ADR, term: '발진' }, { ...ADR, term: '구역' }] }).allText;
      expect(text).toContain('가장 높은 쌍(합성약 A — 발진) 기준');
    });

    test('쌍별 선택으로 대표 쌍이 바뀌면 세 척도가 함께 바뀌고, 잠근 문항의 점수는 지킨다', () => {
      const c = two(); const [high, low] = c.evalSummary.pairEvals;
      const scored = { ...c, evalSummary: { ...c.evalSummary, kor: '8점 (Probable)', naranjo: '6점 (Probable)', pairEvals: [{ ...high, kor: '8점 (Probable)', naranjo: '6점 (Probable)' }, { ...low, kor: '3점 (Possible)', naranjo: '2점 (Possible)' }] } };
      expect(choosePairWho(scored, '발진', 'Unlikely (가능성 적음)').evalSummary).toMatchObject({ who: POSSIBLE, kor: '3점 (Possible)', naranjo: '2점 (Possible)' });
      const locked = { ...scored, evalSummary: { ...scored.evalSummary, korItems: [{ label: '1. 시간적 선후관계', state: 'ok' as const, score: 8, note: '', locked: true }] } };
      expect(choosePairWho(locked, '발진', 'Unlikely (가능성 적음)').evalSummary).toMatchObject({ who: POSSIBLE, kor: '8점 (Probable)', naranjo: '2점 (Possible)' });
    });

    test('지운 이상반응의 이전 평가로는 복사 전 경고를 띄우지 않는다', () => {
      const c = two(); const pairEvals = c.evalSummary.pairEvals.map((pe) => ({ ...pe, gradeConflict: '안내' }));
      const warned = (rows: AdrRow[]) => kaersCopyWarnings({ ...c, suspectRows: [SUSPECT], adrRows: rows, evalSummary: { ...c.evalSummary, pairEvals } }).join();
      expect(warned([{ ...ADR, term: '발진' }])).toContain('확인할 쌍이 있습니다(발진)');
    });

    test.each(['ai', 'rule'] as const)('평가 창에서 고른 대표 등급은 쌍별 선택보다 우선한다고 알리고, 풀면 가장 높은 쌍으로 돌아간다(%s)', (source) => {
      const onSelectWho = vi.fn();
      const chosen = applyEvalSummaryPatch(two(source), { who: 'Unlikely (가능성 적음)' });
      const changed = choosePairWho(chosen, '구역', 'Certain (확실함)');
      expect(changed.evalSummary.who).toBe('Unlikely (가능성 적음)');
      render(<PairEvalGroups curCase={changed} tools={{ who: true, kor: true, naranjo: true, ctcae: true }} onSelectWho={onSelectWho} />);
      expect(screen.getByText(/대표 등급은 평가자가 고른 Unlikely/)).toBeInTheDocument();
      expect(screen.getByText(/검토의견의 등급은 Probable/)).toBeInTheDocument();
      fireEvent.click(screen.getByRole('button', { name: '자동 판정으로' }));
      expect(onSelectWho).toHaveBeenCalledWith(CASE_GRADE, null);
      expect(choosePairWho(changed, CASE_GRADE, null).evalSummary.who).toBe('Certain (확실함)');
      expect(applyEvalSummaryPatch(changed, { whoLockedFor: undefined }).evalSummary.who).toBe(PROBABLE);
    });
  });

  test('등급 상태는 실제로 표시한 등급과 같은 말을 한다', () => {
    const base = { id: 'p', term: '발진', drug: '합성약 A', kor: '', naranjo: '', ctcae: '', sae: '', outcome: '', aiWho: PROBABLE, ruleWho: POSSIBLE, gradeConflict: '안내' };
    expect(gradeStatusLabel({ ...base, who: PROBABLE })).toBe('등급 확인');
    expect(gradeStatusLabel({ ...base, who: POSSIBLE, whoBlocked: true })).toBe('등급 확인 · 규칙 등급 표시');
    expect(gradeStatusLabel({ ...base, who: POSSIBLE, whoLocked: true })).toBe('평가자 선택');
    expect(gradeStatusLabel({ ...base, who: PROBABLE, gradeConflict: undefined })).toBe('');
  });

  test('화면에서 두 등급을 나란히 보고 고르면 요약과 의견 확인 안내에 바로 반영된다', async () => {
    const { final } = await review(doc(), PROBABLE, { suspect: { action: '용량변경없음' } });
    vi.spyOn(tauriSave, 'loadCasesSafe').mockResolvedValue([JSON.stringify({ ...final, lastStep: 3 })]);
    vi.spyOn(tauriClinical, 'evaluateCausalitySafe').mockResolvedValue(null);
    vi.spyOn(tauriLiterature, 'fetchLiteratureSafe').mockResolvedValue([]);
    render(<App />);
    fireEvent.click((await screen.findByTestId(`doc-card-${final.id}`)).querySelector('.doc-card-open') as HTMLButtonElement);
    const pane = document.getElementById('rightPane') as HTMLElement;
    const item = within(pane).getByRole('button', { name: /말초부종.*등급 확인/ });
    fireEvent.click(item);
    const choice = within(pane).getByRole('group', { name: '말초부종 WHO-UMC 등급 비교' });
    expect(within(choice).getByRole('button', { name: /AI 판단/ })).toHaveAttribute('aria-pressed', 'true');
    fireEvent.click(within(choice).getByRole('button', { name: /규칙 계산/ }));
    expect(within(pane).getByRole('button', { name: /WHO-UMC 등급/ })).toHaveTextContent('Conditional');
    expect(within(pane).getByText(/검토의견의 등급은 Probable/)).toBeInTheDocument();
    expect(within(pane).getByRole('button', { name: /말초부종.*평가자 선택/ })).toBeInTheDocument();
    fireEvent.click(within(choice).getByRole('button', { name: '자동 판정으로' }));
    expect(within(pane).getByRole('button', { name: /WHO-UMC 등급/ })).toHaveTextContent('Probable');
  });
});
