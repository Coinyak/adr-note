import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { A4AdrTable } from '../components/a4/A4AdrTable';
import { EvaluationModal } from '../components/modals/EvaluationModal';
import { PairEvalGrid } from '../components/PairEvalDetail';
import { PairEvalListItem } from '../components/PairEvalListItem';
import { createBlankCase, DEFAULT_REPORT_CONFIG } from '../data/seedCases';
import { formatKorSummary, formatNaranjoSummary } from '../domain/causalityRules';
import { KOR_CHECKLIST_LABELS, NARANJO_CHECKLIST_LABELS } from '../domain/causalityScoring';
import { representativeNote, representativePair } from '../domain/gradeStatus';
import {
  isLegacySummaryNoteOnlyOverlay,
  parseValidSummaryScore,
  resolveEffectiveScaleScore,
  resolveEffectiveScaleSummary,
  SCALE_TOTAL_INCOMPLETE,
} from '../domain/scaleTotal';
import type { AdrCase, CausalityChecklistItem, EvalTab, PairEval } from '../types/adr';
import { applyCaseCausalityFromFacts } from '../workspace/caseCausality';
import { buildKaersReportText } from '../workspace/kaersReportText';
import { pairKey } from '../workspace/pairEvaluation';
import {
  applyEvalSummaryPatchWithStatus,
  choosePairWho,
  resolveChecklistPresentation,
  resolveDisplayedScaleSummary,
  type ChecklistItemEditMeta,
} from '../workspace/whoChoice';
import { parseSavedCases } from '../workspace/workspaceBootstrap';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const DRUG_A = '합성약 A';
const DRUG_B = '합성약 B';
const RASH = '발진';
const POSSIBLE = 'Possible (가능함)';
const PROBABLE = 'Probable (상당히 확실함)';
const ALL_TOOLS = { who: true, kor: true, naranjo: true, ctcae: true };

function makeItems(
  labels: readonly string[],
  scores: readonly number[],
  prefix: string,
  opts?: { unansweredFrom?: number; noteOverride?: Record<number, string>; lockSlots?: number[] },
): CausalityChecklistItem[] {
  return labels.map((label, i) => {
    const slot = i + 1;
    const unanswered = opts?.unansweredFrom !== undefined && slot > opts.unansweredFrom;
    const score = unanswered ? 0 : (scores[i] ?? 0);
    return {
      label,
      score,
      state: unanswered ? 'na' : score > 0 ? 'ok' : score < 0 ? 'no' : 'na',
      note: opts?.noteOverride?.[slot] ?? `${prefix} 원답 ${slot}`,
      ...(unanswered ? { unanswered: true } : {}),
      ...(opts?.lockSlots?.includes(slot) ? { locked: true } : {}),
    };
  });
}

function makeFixture(layout: 'B' | 'AB' | 'BA' = 'AB', detailNote = ''): AdrCase {
  const drugs = layout === 'B' ? [DRUG_B] : layout === 'BA' ? [DRUG_B, DRUG_A] : [DRUG_A, DRUG_B];
  const pairs: PairEval[] = drugs.map((drug, i) => {
    const korItems = makeItems(KOR_CHECKLIST_LABELS, [3, 3], drug);
    const naranjoItems = makeItems(NARANJO_CHECKLIST_LABELS, [0, 2, 1], drug);
    return {
      id: `synth_pair_${i}`,
      drug,
      term: RASH,
      who: POSSIBLE,
      aiWho: POSSIBLE,
      ruleWho: drug === DRUG_B ? PROBABLE : POSSIBLE,
      kor: formatKorSummary(korItems),
      naranjo: formatNaranjoSummary(naranjoItems),
      ctcae: '미평가',
      sae: '비중대',
      outcome: '알 수 없음',
      source: 'ai',
      korItems,
      naranjoItems,
      aiKorItems: structuredClone(korItems),
      aiNaranjoItems: structuredClone(naranjoItems),
    };
  });
  const detail = `2026-08-02 ${drugs.join(', ')} 복용 시작. 2026-08-04 발진 기록.${detailNote ? ` ${detailNote}` : ''}`;
  return {
    ...createBlankCase(),
    id: 'synth_matrix_case',
    isBlank: false,
    title: 'ADR 합성 매트릭스 검사',
    detail,
    rawEmr: detail,
    adrRows: [{ term: RASH, meddra: '', startDate: '2026-08-04', endDate: '', timeNote: '', outcome: '알 수 없음', sae: '비중대', action: '' }],
    suspectRows: drugs.map((drug) => ({
      drug, kpicQuery: '', dose: '', doseNote: '', freq: 'qd', interval: '',
      startDate: '2026-08-02', endDate: '', indication: '', meddraCode: '',
      action: '용량변경없음', rechallenge: '모름', lot: '',
    })),
    evalSummary: {
      ...createBlankCase().evalSummary,
      who: POSSIBLE,
      pairEvals: pairs,
      kor: pairs[0].kor,
      naranjo: pairs[0].naranjo,
      korItems: structuredClone(pairs[0].korItems),
      naranjoItems: structuredClone(pairs[0].naranjoItems),
    },
  };
}

const findDrug = (c: AdrCase, drug: string) => c.evalSummary.pairEvals!.find((p) => p.drug === drug)!;

function ModalTestHarness({
  initial,
  initialTab,
  onEvent,
}: {
  initial: AdrCase;
  initialTab: EvalTab;
  onEvent: { saves: number; toasts: number; recomputes: number; rejected: number };
}) {
  const [curCase, setCurCase] = useState(initial);
  const [tab, setTab] = useState<EvalTab>(initialTab);
  const onUpdate = (patch: Partial<AdrCase['evalSummary']>, silent?: boolean, meta?: ChecklistItemEditMeta) => {
    const res = applyEvalSummaryPatchWithStatus(curCase, patch, meta);
    if (res.status === 'rejected') {
      onEvent.rejected += 1;
      return;
    }
    if (res.status === 'unchanged') return;
    setCurCase(res.next);
    onEvent.saves += 1;
    if (!silent) {
      onEvent.toasts += 1;
      if ('korItems' in patch || 'naranjoItems' in patch || 'whoLockedFor' in patch || Boolean(meta?.action)) {
        onEvent.recomputes += 1;
      }
    }
  };
  return (
    <>
      <output data-testid="harness-case">{JSON.stringify(curCase.evalSummary)}</output>
      <EvaluationModal curCase={curCase} evalTab={tab} setEvalTab={setTab} onUpdateEvalSummary={onUpdate} onClose={vi.fn()} />
    </>
  );
}

const readHarnessSummary = () => JSON.parse(screen.getByTestId('harness-case').textContent || '{}') as AdrCase['evalSummary'];

describe('A. 연속 복원 48조합 · 양방향 UI · 전환 무결성', () => {
  const cases = (['kor', 'naranjo'] as const).flatMap((scale) =>
    (['B', 'AB', 'BA'] as const).flatMap((layout) =>
      ([true, false] as const).flatMap((same) =>
        (['case', 'pair'] as const).flatMap((scope) =>
          (['fixed', 'presentation'] as const).map((mode) => ({ scale, layout, same, scope, mode })),
        ),
      ),
    ),
  );

  test.each(cases)(
    '$scale / $layout / same=$same / $scope / $mode: 2회 연속 복원은 대상 고정·무변화·타 소유자 보존',
    ({ scale, layout, same, scope, mode }) => {
      const doc = makeFixture(layout);
      const b = findDrug(doc, DRUG_B);
      const key = scale === 'kor' ? 'korItems' : 'naranjoItems';
      b.who = PROBABLE;
      b.aiWho = PROBABLE;
      doc.evalSummary.who = PROBABLE;
      Object.assign(doc.evalSummary[key]![0], { note: 'C', locked: true });
      Object.assign(b[key]![0], { note: same ? 'C' : 'B', locked: true });

      const target = scope === 'case' ? { kind: 'case' as const } : { kind: 'pair' as const, pairKey: pairKey(b.term, b.drug) };
      const otherSnapshot = structuredClone(scope === 'case' ? b[key] : doc.evalSummary[key]);
      const aiSnapshot = structuredClone(doc.evalSummary.pairEvals!.map((p) => [p.id, p.aiWho, p.aiKorItems, p.aiNaranjoItems]));
      const readOther = (d: AdrCase) => (scope === 'case' ? findDrug(d, DRUG_B)[key] : d.evalSummary[key]);
      const readAi = (d: AdrCase) => d.evalSummary.pairEvals!.map((p) => [p.id, p.aiWho, p.aiKorItems, p.aiNaranjoItems]);
      const runReset = (d: AdrCase, t: typeof target) => applyEvalSummaryPatchWithStatus(d, {}, {
        caseId: d.id, target: t, resetScale: scale, action: { kind: 'reset', scale },
      });

      const initialTarget = resolveChecklistPresentation(doc, scale, target).target;
      expect(initialTarget).toEqual(target);

      const once = runReset(doc, initialTarget);
      expect(once.status).toBe('applied');
      expect((scope === 'case' ? once.next.evalSummary[key] : findDrug(once.next, DRUG_B)[key])?.[0].locked).toBeFalsy();
      expect(readOther(once.next)).toEqual(otherSnapshot);
      expect(readAi(once.next)).toEqual(aiSnapshot);
      const afterFirstSnapshot = structuredClone(once.next);

      const secondTarget = mode === 'fixed' ? target : resolveChecklistPresentation(once.next, scale, target).target;
      expect(secondTarget).toEqual(target);
      const twice = runReset(once.next, secondTarget);
      expect(twice.status).toBe('unchanged');
      expect(twice.next).toEqual(afterFirstSnapshot);
      expect(readOther(twice.next)).toEqual(otherSnapshot);
      expect(readAi(twice.next)).toEqual(aiSnapshot);
    },
  );

  test.each(['kor', 'naranjo'] as const)(
    '%s UI: 사례 선행 연속 복원은 B 메모·잠금·AI 원답을 지키고 2회차는 저장·토스트·재계산 0회',
    (scale) => {
      const doc = makeFixture('AB');
      const b = findDrug(doc, DRUG_B);
      const key = scale === 'kor' ? 'korItems' : 'naranjoItems';
      const label = scale === 'kor' ? KOR_CHECKLIST_LABELS[0] : NARANJO_CHECKLIST_LABELS[0];
      b.who = PROBABLE;
      b.aiWho = PROBABLE;
      doc.evalSummary.who = PROBABLE;
      Object.assign(doc.evalSummary[key]![0], { note: '독립 사례 메모', locked: true });
      Object.assign(b[key]![0], { note: 'B 수동 근거 보존', locked: true });
      const bSnapshot = structuredClone(b[key]![0]);
      const aiSnapshot = structuredClone(b[scale === 'kor' ? 'aiKorItems' : 'aiNaranjoItems']);

      const events = { saves: 0, toasts: 0, recomputes: 0, rejected: 0 };
      const { unmount } = render(<ModalTestHarness initial={doc} initialTab={scale} onEvent={events} />);
      const modal = () => screen.getByTestId('eval-checklist-modal');
      fireEvent.click(within(modal()).getByTestId('eval-edit-case'));
      expect(within(modal()).getByTestId('eval-edit-target')).toHaveTextContent('편집 대상: 사례');

      const resetBtn = within(modal()).getByRole('button', { name: /초기 판정 복원/ });
      fireEvent.click(resetBtn);
      expect(events).toEqual({ saves: 1, toasts: 1, recomputes: 1, rejected: 0 });
      expect(within(modal()).getByTestId('eval-edit-target')).toHaveTextContent('편집 대상: 사례');
      expect(within(modal()).getByTestId('eval-edit-pair')).toBeVisible();

      fireEvent.click(resetBtn);
      expect(events).toEqual({ saves: 1, toasts: 1, recomputes: 1, rejected: 0 });
      expect(within(modal()).getByTestId('eval-edit-target')).toHaveTextContent('편집 대상: 사례');
      const s = readHarnessSummary();
      expect(s[key]?.[0].locked).toBeFalsy();
      expect(s.pairEvals!.find((p) => p.drug === DRUG_B)![key]![0]).toEqual(bSnapshot);
      expect(s.pairEvals!.find((p) => p.drug === DRUG_B)![scale === 'kor' ? 'aiKorItems' : 'aiNaranjoItems']).toEqual(aiSnapshot);

      fireEvent.click(within(modal()).getByTestId('eval-edit-pair'));
      expect(within(modal()).getByTestId('eval-edit-target')).toHaveTextContent(`${DRUG_B} — ${RASH}`);
      expect(within(modal()).getByLabelText(`${label} 근거`)).toHaveValue('B 수동 근거 보존');

      unmount();
      const [reopened] = parseSavedCases([JSON.stringify({ ...doc, evalSummary: s })], DEFAULT_REPORT_CONFIG);
      expect(resolveChecklistPresentation(reopened, scale).target).toEqual({ kind: 'pair', pairKey: pairKey(RASH, DRUG_B) });
      expect(findDrug(reopened, DRUG_B)[key]![0]).toEqual(bSnapshot);
    },
  );

  test('쌍 선행 연속 복원 및 탭 전환·사례 변경·동점 복귀·삭제·중복 시 과거 선택이 새 대상에 적용되지 않는다', () => {
    const doc = makeFixture('AB');
    const b = findDrug(doc, DRUG_B);
    b.who = PROBABLE;
    b.whoLocked = true;
    doc.evalSummary.who = PROBABLE;
    Object.assign(doc.evalSummary.naranjoItems![0], { note: '사례 메모', locked: true });
    Object.assign(b.naranjoItems![0], { note: '쌍 직접 메모', locked: true });
    const events = { saves: 0, toasts: 0, recomputes: 0, rejected: 0 };
    const { rerender } = render(<ModalTestHarness initial={doc} initialTab="naranjo" onEvent={events} />);
    const modal = () => screen.getByTestId('eval-checklist-modal');

    expect(within(modal()).getByTestId('eval-edit-target')).toHaveTextContent(`${DRUG_B} — ${RASH}`);
    expect(within(modal()).getByTestId('eval-edit-case')).toBeVisible();
    const resetBtn = within(modal()).getByRole('button', { name: /초기 판정 복원/ });
    fireEvent.click(resetBtn);
    fireEvent.click(resetBtn);
    expect(events).toEqual({ saves: 1, toasts: 1, recomputes: 1, rejected: 0 });
    expect(within(modal()).getByTestId('eval-edit-target')).toHaveTextContent(`${DRUG_B} — ${RASH}`);
    const afterPairReset = readHarnessSummary();
    expect(afterPairReset.naranjoItems?.[0]).toMatchObject({ note: '사례 메모', locked: true });
    expect(afterPairReset.pairEvals!.find((p) => p.drug === DRUG_B)!.naranjoItems?.[0].locked).toBeFalsy();

    // 탭 전환 시 kor는 독립 선택 유지
    expect(resolveChecklistPresentation(doc, 'kor', undefined).target.kind).toBe('pair');

    // 동점 복귀 시에도 열린 창의 명시 target B는 유지되고 기본값만 사례로 돌아감
    const tied = choosePairWho(doc, b.id, null);
    expect(resolveChecklistPresentation(tied, 'naranjo', { kind: 'pair', pairKey: pairKey(RASH, DRUG_B) }).target).toEqual({ kind: 'pair', pairKey: pairKey(RASH, DRUG_B) });
    expect(resolveChecklistPresentation(tied, 'naranjo').target).toEqual({ kind: 'case' });
    const deleted: AdrCase = { ...doc, evalSummary: { ...doc.evalSummary, pairEvals: [] } };
    expect(applyEvalSummaryPatchWithStatus(deleted, {}, { caseId: doc.id, target: { kind: 'pair', pairKey: pairKey(RASH, DRUG_B) }, action: { kind: 'reset', scale: 'naranjo' } }).status).toBe('rejected');
    const dup: AdrCase = { ...doc, evalSummary: { ...doc.evalSummary, pairEvals: [b, { ...b, id: 'dup_b' }] } };
    expect(applyEvalSummaryPatchWithStatus(dup, {}, { caseId: doc.id, target: { kind: 'pair', pairKey: pairKey(RASH, DRUG_B) }, action: { kind: 'reset', scale: 'naranjo' } }).status).toBe('rejected');
    const otherCase: AdrCase = { ...doc, id: 'other_case' };
    expect(applyEvalSummaryPatchWithStatus(otherCase, {}, { caseId: doc.id, target: { kind: 'case' }, action: { kind: 'reset', scale: 'naranjo' } }).status).toBe('rejected');
    const offTable: AdrCase = { ...doc, evalSummary: { ...doc.evalSummary, pairEvals: [{ ...b, id: 'off_0_b' }] } };
    expect(resolveChecklistPresentation(offTable, 'naranjo', { kind: 'pair', pairKey: pairKey(RASH, DRUG_B) }).target).toEqual({ kind: 'case' });
    rerender(<EvaluationModal curCase={otherCase} evalTab="naranjo" setEvalTab={vi.fn()} onClose={vi.fn()} />);
    expect(screen.getByTestId('eval-edit-target')).toHaveTextContent(`${DRUG_B} — ${RASH}`);
  });
});

describe('B. 대표 선정 · 유효 점수 기반 비교 · 화면/내보내기 일치', () => {
  test.each(['kor', 'naranjo'] as const)(
    '%s: 미완성 문항 수(0점 추가)와 낡은 요약 점수가 대표를 빼앗지 않고 모든 화면·KAERS가 일치한다',
    (scale) => {
      const labels = scale === 'kor' ? KOR_CHECKLIST_LABELS : NARANJO_CHECKLIST_LABELS;
      const full = labels.length;
      const bScores = scale === 'kor' ? [3, 3] : [0, 2, 1];
      const baseFew = makeFixture('AB');
      const aFew = findDrug(baseFew, DRUG_A);
      const aMany = structuredClone(aFew);
      aFew[`${scale}Items`] = makeItems(labels, bScores, DRUG_A, { unansweredFrom: scale === 'kor' ? 5 : 2 });
      aFew[scale] = (scale === 'kor' ? formatKorSummary : formatNaranjoSummary)(aFew[`${scale}Items`]!);
      aMany[`${scale}Items`] = makeItems(labels, bScores, DRUG_A, { unansweredFrom: full - 1 });
      aMany[scale] = (scale === 'kor' ? formatKorSummary : formatNaranjoSummary)(aMany[`${scale}Items`]!);

      for (const variant of [aFew, aMany]) {
        const c = makeFixture('AB');
        c.evalSummary.pairEvals![0] = variant;
        expect(representativePair(c.evalSummary.pairEvals)?.drug).toBe(DRUG_B);
        expect(resolveChecklistPresentation(c, scale).target).toEqual({ kind: 'pair', pairKey: pairKey(RASH, DRUG_B) });
        const kaers = buildKaersReportText(c, { evalTools: ALL_TOOLS }).sections[5].text;
        expect(kaers).not.toContain(`가장 높은 쌍(${DRUG_A}`);
        expect(kaers).toContain(`가장 높은 쌍(${DRUG_B}`);
      }

      // 낡은 요약 점수: A 실제 합 0/1점·저장 9/6점 vs B 6/3점 + 무관한 본문/행 순서 불변
      for (const [layout, extra] of [['AB', ''], ['BA', '무관한 추적 기록 추가.']] as const) {
        const c = makeFixture(layout, extra);
        const a = findDrug(c, DRUG_A);
        a[`${scale}Items`] = makeItems(labels, scale === 'kor' ? [-3, 3] : [0, 0, 1], DRUG_A);
        a[scale] = scale === 'kor' ? '9점 (Probable)' : '6점 (Probable)';
        expect(representativePair(c.evalSummary.pairEvals)?.drug).toBe(DRUG_B);
        expect(representativeNote(c.evalSummary.pairEvals)).toContain(DRUG_B);
        expect(resolveDisplayedScaleSummary(c, scale)).toBe(scale === 'kor' ? '6점 (Probable)' : '3점 (Possible)');
        const kaers = buildKaersReportText(c, { evalTools: ALL_TOOLS }).sections[5].text;
        expect(kaers).not.toContain(`가장 높은 쌍(${DRUG_A}`);
        render(
          <>
            <PairEvalGrid pe={a} />
            <PairEvalListItem pe={a} origIdx={0} isOpen={false} tools={ALL_TOOLS} onToggle={vi.fn()} />
            <A4AdrTable curCase={{ ...c, evalSummary: { ...c.evalSummary, pairEvals: [a] } }} onUpdateCase={vi.fn()} pairEvals={[a]} expandedAdrEval={null} setExpandedAdrEval={vi.fn()} />
          </>,
        );
        expect(screen.getAllByText(scale === 'kor' ? '0점 (Unlikely)' : '1점 (Possible)').length).toBeGreaterThanOrEqual(1);
        cleanup();
      }
    },
  );

  test('유효 0점과 음수는 미완성·미산정·평가불가·불가능·읽을 수 없는 숫자 문자열을 항상 이긴다', () => {
    expect(parseValidSummaryScore('미완성 (7/8문항)', 'kor')).toBeNull();
    expect(parseValidSummaryScore('미산정', 'kor')).toBeNull();
    expect(parseValidSummaryScore('평가불가 (정보 부족)', 'kor')).toBeNull();
    expect(parseValidSummaryScore('확인 9', 'kor')).toBeNull();
    expect(parseValidSummaryScore('0점 (정보 부족)', 'kor')).toBeNull();
    expect(parseValidSummaryScore('99점 (Certain)', 'kor')).toBeNull();
    expect(parseValidSummaryScore('6점 (Certain)', 'kor')).toBeNull();
    expect(parseValidSummaryScore('0점 (Unlikely)', 'kor')).toBe(0);
    expect(parseValidSummaryScore('-3점 (Unlikely)', 'kor')).toBe(-3);

    const negKor: PairEval = {
      id: 'neg', drug: DRUG_B, term: RASH, who: POSSIBLE, kor: '-3점 (Unlikely)', naranjo: '0점 (Doubtful)',
      ctcae: '미평가', sae: '', outcome: '',
      korItems: makeItems(KOR_CHECKLIST_LABELS, [-3], DRUG_B),
    };
    for (const bad of ['미완성 (7/8문항)', '미산정', '미평가', '평가불가 (정보 부족)', '확인 9', '99점 (Certain)', '6점 (Certain)']) {
      const other: PairEval = { ...negKor, id: 'bad', drug: DRUG_A, kor: bad, korItems: undefined };
      expect(resolveEffectiveScaleScore(bad, undefined, 'kor')).toBeNull();
      expect(representativePair([other, negKor])?.drug).toBe(DRUG_B);
    }
  });
});

describe('C. 구형 요약 전용 문서 메모 보존 및 5종 대조군', () => {
  test.each(['kor', 'naranjo'] as const)(
    '%s 구형 요약 전용: 초기 미응답 행 표시 · 메모 수정 · 저장/재열기 · 재계산 · 복원 왕복',
    async (scale) => {
      const summaryText = scale === 'kor' ? '12점 (Certain)' : '9점 (Definite)';
      const aiKey = scale === 'kor' ? 'aiKor' : 'aiNaranjo';
      const itemsKey = scale === 'kor' ? 'korItems' : 'naranjoItems';
      const aiItemsKey = scale === 'kor' ? 'aiKorItems' : 'aiNaranjoItems';
      const expectedRows = scale === 'kor' ? 8 : 10;
      const firstLabel = scale === 'kor' ? KOR_CHECKLIST_LABELS[0] : NARANJO_CHECKLIST_LABELS[0];

      const doc = makeFixture('B');
      const b = findDrug(doc, DRUG_B);
      b[scale] = summaryText;
      b[aiKey] = summaryText;
      delete b[itemsKey];
      delete b[aiItemsKey];
      doc.evalSummary[scale] = summaryText;
      delete doc.evalSummary[itemsKey];

      const events = { saves: 0, toasts: 0, recomputes: 0, rejected: 0 };
      const { unmount } = render(<ModalTestHarness initial={doc} initialTab={scale} onEvent={events} />);
      const modal = () => screen.getByTestId('eval-checklist-modal');
      expect(within(modal()).getAllByText('미응답')).toHaveLength(expectedRows);
      expect(within(modal()).getByText((text) => text.includes(summaryText))).toBeTruthy();

      fireEvent.change(within(modal()).getByLabelText(`${firstLabel} 근거`), { target: { value: '근거만 변경' } });
      const afterNote = readHarnessSummary();
      const bAfterNote = afterNote.pairEvals!.find((p) => p.drug === DRUG_B)!;
      expect(bAfterNote[itemsKey]).toHaveLength(1);
      expect(bAfterNote[itemsKey]![0]).toMatchObject({ note: '근거만 변경', locked: true, unanswered: true });
      expect(isLegacySummaryNoteOnlyOverlay(summaryText, bAfterNote[itemsKey], scale, bAfterNote[aiItemsKey])).toBe(true);
      expect(bAfterNote[scale]).toBe(summaryText);
      expect(bAfterNote[aiKey]).toBe(summaryText);
      expect(resolveEffectiveScaleSummary(bAfterNote[scale], bAfterNote[itemsKey], scale, bAfterNote[aiItemsKey])).toBe(summaryText);

      unmount();
      const [reopened] = parseSavedCases([JSON.stringify({ ...doc, evalSummary: afterNote })], DEFAULT_REPORT_CONFIG);
      const recalculated = await applyCaseCausalityFromFacts(reopened, 'clinical', DEFAULT_REPORT_CONFIG);
      const bRecalc = findDrug(recalculated, DRUG_B);
      expect(bRecalc[itemsKey]).toHaveLength(1);
      expect(bRecalc[itemsKey]![0]).toMatchObject({ note: '근거만 변경', locked: true, unanswered: true });
      expect(bRecalc[scale]).toBe(summaryText);
      expect(bRecalc[aiKey]).toBe(summaryText);
      expect(resolveChecklistPresentation(recalculated, scale).summary).toBe(summaryText);
      expect(resolveChecklistPresentation(recalculated, scale).items).toHaveLength(expectedRows);

      // 복원하면 구형 요약 전용 상태로 깨끗하게 복귀
      const resetRes = applyEvalSummaryPatchWithStatus(recalculated, {}, {
        caseId: recalculated.id,
        target: { kind: 'pair', pairKey: pairKey(RASH, DRUG_B) },
        action: { kind: 'reset', scale },
      });
      expect(resetRes.status).toBe('applied');
      expect(findDrug(resetRes.next, DRUG_B)[scale]).toBe(summaryText);
      expect(findDrug(resetRes.next, DRUG_B)[itemsKey]).toBeUndefined();
    },
  );

  test('대조군 5종: 새 미완성·전부 미응답·부분 응답·명시적 0점·배지 첫 클릭이 과거 요약을 되살리지 않는다', () => {
    // 1. 새 미완성 문서
    const partial = makeItems(KOR_CHECKLIST_LABELS, [3], DRUG_B, { unansweredFrom: 1 });
    expect(resolveEffectiveScaleSummary('12점 (Certain)', partial, 'kor')).toBe(`${SCALE_TOTAL_INCOMPLETE} (1/8문항)`);

    // 2. 전부 미응답(잠금 없음) & AI 원문항 있는 전부 미응답 + 메모 잠금
    const allBlankUnlocked = makeItems(KOR_CHECKLIST_LABELS, [], DRUG_B, { unansweredFrom: 0, noteOverride: Object.fromEntries(KOR_CHECKLIST_LABELS.map((_, i) => [i + 1, ''])) });
    expect(resolveEffectiveScaleSummary('12점 (Certain)', allBlankUnlocked, 'kor')).toBe(`${SCALE_TOTAL_INCOMPLETE} (0/8문항)`);
    const aiItemizedLocked = makeItems(KOR_CHECKLIST_LABELS, [], DRUG_B, { unansweredFrom: 0, lockSlots: [1] });
    expect(resolveEffectiveScaleSummary('12점 (Certain)', aiItemizedLocked, 'kor', allBlankUnlocked)).toBe(`${SCALE_TOTAL_INCOMPLETE} (0/8문항)`);

    // 3. 부분 응답 + 미응답 메모 잠금
    const partialLockedNote = makeItems(KOR_CHECKLIST_LABELS, [3], DRUG_B, { unansweredFrom: 1, lockSlots: [2] });
    expect(resolveEffectiveScaleSummary('12점 (Certain)', partialLockedNote, 'kor')).toBe(`${SCALE_TOTAL_INCOMPLETE} (1/8문항)`);

    // 4. 명시적 0점 완결 문서
    const explicitZero = makeItems(KOR_CHECKLIST_LABELS, [0, 0, 0, 0, 0, 0, 0, 0], DRUG_B);
    expect(resolveEffectiveScaleSummary('12점 (Certain)', explicitZero, 'kor')).toBe('0점 (Unlikely)');

    // 5. 구형 요약 문서에서 배지를 처음 클릭하면 미완성(1/8문항)으로 전환
    const legacy = makeFixture('B');
    const b = findDrug(legacy, DRUG_B);
    b.kor = '12점 (Certain)';
    b.aiKor = '12점 (Certain)';
    delete b.korItems;
    delete b.aiKorItems;
    legacy.evalSummary.kor = '12점 (Certain)';
    delete legacy.evalSummary.korItems;
    const afterBadge = applyEvalSummaryPatchWithStatus(legacy, {}, {
      caseId: legacy.id,
      target: { kind: 'pair', pairKey: pairKey(RASH, DRUG_B) },
      action: { kind: 'badge', scale: 'kor', slot: 1, state: 'ok', score: 3 },
    });
    expect(afterBadge.status).toBe('applied');
    expect(findDrug(afterBadge.next, DRUG_B).korItems).toHaveLength(1);
    expect(findDrug(afterBadge.next, DRUG_B).kor).toBe(`${SCALE_TOTAL_INCOMPLETE} (1/8문항)`);
    expect(resolveChecklistPresentation(afterBadge.next, 'kor').summary).toBe(`${SCALE_TOTAL_INCOMPLETE} (1/8문항)`);
    expect(resolveChecklistPresentation(afterBadge.next, 'kor').items).toHaveLength(8);
  });
});

test('열린 창에서 선택한 쌍이 사라지면 다른 쌍으로 편집 대상을 넘기지 않는다', () => {
  const doc = makeFixture('AB');
  const b = findDrug(doc, DRUG_B);
  b.who = PROBABLE;
  b.whoLocked = true;
  const props = { evalTab: 'naranjo' as const, setEvalTab: vi.fn(), onClose: vi.fn(), onUpdateEvalSummary: vi.fn() };
  const { rerender } = render(<EvaluationModal curCase={doc} {...props} />);
  expect(screen.getByTestId('eval-edit-target')).toHaveTextContent(DRUG_B);
  fireEvent.click(screen.getByRole('button', { name: /초기 판정 복원/ }));
  const changed = { ...doc, evalSummary: { ...doc.evalSummary, pairEvals: [findDrug(doc, DRUG_A)] } };
  rerender(<EvaluationModal curCase={changed} {...props} />);
  expect(screen.queryByTestId('eval-edit-target')).toBeNull();
  expect(screen.queryByRole('button', { name: /초기 판정 복원/ })).toBeNull();
  rerender(<EvaluationModal curCase={{ ...changed, id: 'other' }} {...props} />);
  expect(screen.getByTestId('eval-edit-target')).toHaveTextContent(DRUG_A);
});
