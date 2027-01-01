import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { A4AdrTable } from '../components/a4/A4AdrTable';
import { EvaluationModal } from '../components/modals/EvaluationModal';
import { KorItemList, NaranjoItemList, PairEvalGrid } from '../components/PairEvalDetail';
import { PairEvalListItem } from '../components/PairEvalListItem';
import { createBlankCase, DEFAULT_REPORT_CONFIG } from '../data/seedCases';
import { formatKorSummary, formatNaranjoSummary } from '../domain/causalityRules';
import { KOR_CHECKLIST_LABELS, NARANJO_CHECKLIST_LABELS } from '../domain/causalityScoring';
import { uniqueRepresentativePair } from '../domain/gradeStatus';
import { resolveEffectiveScaleSummary } from '../domain/scaleTotal';
import * as tauriClinical from '../services/tauri/clinical';
import type { AdrCase, CausalityChecklistItem, EvalTab, PairEval } from '../types/adr';
import { applyCaseCausalityFromFacts } from '../workspace/caseCausality';
import { buildKaersReportText } from '../workspace/kaersReportText';
import { pairKey } from '../workspace/pairEvaluation';
import {
  applyEvalSummaryPatch,
  choosePairWho,
  resolveChecklistPresentation,
  resolveDisplayedScaleSummary,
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

function buildItems(
  labels: readonly string[],
  scores: Record<number, number>,
  opts?: { notes?: Record<number, string>; locked?: number[]; unanswered?: number[] },
): CausalityChecklistItem[] {
  return labels.map((label, idx) => {
    const slot = idx + 1;
    const unanswered = Boolean(opts?.unanswered?.includes(slot));
    const score = unanswered ? 0 : (scores[slot] ?? 0);
    return {
      label,
      state: unanswered ? 'na' : score > 0 ? 'ok' : score < 0 ? 'no' : 'na',
      score,
      note: opts?.notes?.[slot] ?? `원답 ${slot}`,
      ...(unanswered ? { unanswered: true } : {}),
      ...(opts?.locked?.includes(slot) ? { locked: true } : {}),
    };
  });
}

function makeSinglePairCase(opts?: {
  caseKorScore?: number;
  caseNarScore?: number;
  caseKorNote?: string;
  caseNarNote?: string;
  lockCase?: boolean;
  lockPairNar?: boolean;
  pairNarNote?: string;
}): AdrCase {
  const pairKor = buildItems(KOR_CHECKLIST_LABELS, { 1: 3, 2: 3 }, { notes: { 1: 'B 한국형 원답 1' } });
  const pairNar = buildItems(NARANJO_CHECKLIST_LABELS, { 1: 0, 2: 2, 3: 1 }, {
    notes: { 1: opts?.pairNarNote ?? 'B 나란조 원답 1' },
    locked: opts?.lockPairNar ? [1] : [],
  });
  const caseKor = buildItems(KOR_CHECKLIST_LABELS, { 1: opts?.caseKorScore ?? -3, 2: 3 }, {
    notes: { 1: opts?.caseKorNote ?? '사례 한국형 정정' },
    locked: opts?.lockCase ? [1] : [],
  });
  const caseNar = buildItems(NARANJO_CHECKLIST_LABELS, { 1: opts?.caseNarScore ?? 1, 2: 2, 3: 1 }, {
    notes: { 1: opts?.caseNarNote ?? '사례 나란조 정정' },
    locked: opts?.lockCase ? [1] : [],
  });
  const detail = '2026-08-02 합성약 B 복용 시작. 2026-08-04 발진 기록.';
  return {
    ...createBlankCase(),
    id: 'synth_ownership_single',
    isBlank: false,
    title: '합성 소유권 점검',
    detail,
    rawEmr: detail,
    adrRows: [{ term: RASH, meddra: '', startDate: '2026-08-04', endDate: '', timeNote: '', outcome: '알 수 없음', sae: '비중대', action: '' }],
    suspectRows: [{ drug: DRUG_B, kpicQuery: '', dose: '', doseNote: '', freq: 'qd', interval: '', startDate: '2026-08-02', endDate: '', indication: '', meddraCode: '', action: '용량변경없음', rechallenge: '모름', lot: '' }],
    evalSummary: {
      ...createBlankCase().evalSummary,
      who: POSSIBLE,
      kor: formatKorSummary(caseKor),
      naranjo: formatNaranjoSummary(caseNar),
      korItems: caseKor,
      naranjoItems: caseNar,
      pairEvals: [{
        id: 'synth_pair_0',
        drug: DRUG_B,
        term: RASH,
        who: POSSIBLE,
        aiWho: POSSIBLE,
        ruleWho: PROBABLE,
        kor: formatKorSummary(pairKor),
        naranjo: formatNaranjoSummary(pairNar),
        ctcae: '미평가',
        sae: '비중대',
        outcome: '알 수 없음',
        source: 'ai',
        korItems: pairKor,
        naranjoItems: pairNar,
        aiKorItems: structuredClone(pairKor),
        aiNaranjoItems: structuredClone(pairNar),
      }],
    },
  };
}

function makeTieCase(reverse = false): AdrCase {
  const drugs = reverse ? [DRUG_B, DRUG_A] : [DRUG_A, DRUG_B];
  const pairs: PairEval[] = drugs.map((drug, idx) => {
    const korItems = buildItems(KOR_CHECKLIST_LABELS, { 1: 3, 2: 3 }, { notes: { 1: `${drug} 원답 1` } });
    const naranjoItems = buildItems(NARANJO_CHECKLIST_LABELS, { 1: 0, 2: 2, 3: 1 }, { notes: { 1: `${drug} 원답 1` } });
    return {
      id: `tie_pair_${idx}`,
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
  const detail = `2026-08-02 ${drugs.join(', ')} 복용 시작. 2026-08-04 발진 기록.`;
  return {
    ...createBlankCase(),
    id: 'synth_ownership_tie',
    isBlank: false,
    detail,
    rawEmr: detail,
    adrRows: [{ term: RASH, meddra: '', startDate: '2026-08-04', endDate: '', timeNote: '', outcome: '알 수 없음', sae: '비중대', action: '' }],
    suspectRows: drugs.map((drug) => ({ drug, kpicQuery: '', dose: '', doseNote: '', freq: 'qd', interval: '', startDate: '2026-08-02', endDate: '', indication: '', meddraCode: '', action: '용량변경없음', rechallenge: '모름', lot: '' })),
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

function ModalHarness({ initial, initialTab }: { initial: AdrCase; initialTab: EvalTab }) {
  const [state, setState] = useState(initial);
  const [tab, setTab] = useState<EvalTab>(initialTab);
  return (
    <>
      <output data-testid="state-json">{JSON.stringify(state.evalSummary)}</output>
      <EvaluationModal
        curCase={state}
        evalTab={tab}
        setEvalTab={setTab}
        onUpdateEvalSummary={(patch, _silent, meta) => {
          setState((prev) => applyEvalSummaryPatch(prev, patch, meta));
        }}
        onClose={vi.fn()}
      />
    </>
  );
}

const readSummary = () => JSON.parse(screen.getByTestId('state-json').textContent || '{}') as AdrCase['evalSummary'];
const pairBOf = (summary: AdrCase['evalSummary']) => summary.pairEvals!.find((p) => p.drug === DRUG_B)!;

describe('증상 A·B: 단일 대상 표시·합계 일치·메모 수정 시 타 점수 불변', () => {
  test('사례만 수동 정정된 단일 쌍: 사례 0/4점과 B 6/3점이 섞이지 않고, 전환 버튼으로 각각 전환·편집된다', () => {
    const c = makeSinglePairCase({ lockCase: true });
    expect(resolveDisplayedScaleSummary(c, 'kor')).toBe('0점 (Unlikely)');
    expect(resolveDisplayedScaleSummary(c, 'naranjo')).toBe('4점 (Possible)');

    const kaers = buildKaersReportText(c, { evalTools: { who: true, kor: true, naranjo: true, ctcae: true } }).allText;
    expect(kaers).toContain('한국형: 0점 (Unlikely) / Naranjo: 4점 (Possible)');
    expect(kaers).toContain('한국형 6점 (Probable) / Naranjo 3점 (Possible)');

    render(<ModalHarness initial={c} initialTab="kor" />);
    const modal = () => screen.getByTestId('eval-checklist-modal');
    expect(within(modal()).getByTestId('eval-edit-target')).toHaveTextContent('편집 대상: 사례');
    expect(within(modal()).getByText(/0점 \(Unlikely\)/)).toBeTruthy();

    fireEvent.change(within(modal()).getByLabelText(`${KOR_CHECKLIST_LABELS[0]} 근거`), { target: { value: '사례 근거만 수정' } });
    let s = readSummary();
    expect(s.korItems?.[0]).toMatchObject({ score: -3, state: 'no', note: '사례 근거만 수정', locked: true });
    expect(pairBOf(s).korItems?.[0]).toMatchObject({ score: 3, state: 'ok', note: 'B 한국형 원답 1' });
    expect(pairBOf(s).korItems?.[0].locked).toBeFalsy();
    expect(pairBOf(s).kor).toBe('6점 (Probable)');

    fireEvent.click(within(modal()).getByTestId('eval-edit-pair'));
    expect(within(modal()).getByTestId('eval-edit-target')).toHaveTextContent(`${DRUG_B} — ${RASH}`);
    expect(within(modal()).getByText(/6점 \(Probable\)/)).toBeTruthy();

    fireEvent.change(within(modal()).getByLabelText(`${KOR_CHECKLIST_LABELS[0]} 근거`), { target: { value: 'B 근거만 수정' } });
    s = readSummary();
    expect(pairBOf(s).korItems?.[0]).toMatchObject({ score: 3, state: 'ok', note: 'B 근거만 수정', locked: true });
    expect(s.korItems?.[0]).toMatchObject({ score: -3, state: 'no', note: '사례 근거만 수정', locked: true });

    const [reopened] = parseSavedCases([JSON.stringify({ ...c, evalSummary: s })], DEFAULT_REPORT_CONFIG);
    expect(reopened.evalSummary.korItems?.[0]).toMatchObject({ score: -3, note: '사례 근거만 수정', locked: true });
    expect(pairBOf(reopened.evalSummary).korItems?.[0]).toMatchObject({ score: 3, note: 'B 근거만 수정', locked: true });

    fireEvent.click(within(modal()).getByTestId('eval-edit-case'));
    expect(within(modal()).getByTestId('eval-edit-target')).toHaveTextContent('편집 대상: 사례');
    expect(within(modal()).getByText(/0점 \(Unlikely\)/)).toBeTruthy();
  });

  test('쌍 상세·목록·ADR 표·오른쪽 요약은 같은 대상에 대해 같은 수치를 보여 주고, 일반·동점·무쌍은 전환 버튼을 숨긴다', () => {
    const c = makeSinglePairCase({ lockCase: true });
    const pair = pairBOf(c.evalSummary);
    render(
      <>
        <PairEvalGrid pe={pair} />
        <PairEvalListItem pe={pair} origIdx={0} isOpen={false} tools={{ who: true, kor: true, naranjo: true, ctcae: true }} onToggle={vi.fn()} />
        <KorItemList items={pair.korItems} />
        <NaranjoItemList items={pair.naranjoItems} />
        <A4AdrTable curCase={c} onUpdateCase={vi.fn()} pairEvals={c.evalSummary.pairEvals!} expandedAdrEval={null} setExpandedAdrEval={vi.fn()} />
      </>,
    );
    expect(screen.getAllByText('6점 (Probable)').length).toBeGreaterThanOrEqual(1);
    expect(screen.getAllByText('3점 (Possible)').length).toBeGreaterThanOrEqual(1);
    cleanup();

    const normal = makeSinglePairCase({ lockCase: false });
    const tie = makeTieCase();
    const noPair = { ...createBlankCase(), id: 'no_pair', isBlank: false };
    for (const item of [normal, tie, noPair]) {
      expect(resolveChecklistPresentation(item, 'kor').canSwitchScope).toBe(false);
    }
  });

  test('완결된 문항의 오래된 요약 문자열은 문항 합으로 교정되고, 미완성·미산정·평가불가·구형 요약·유효 0점은 보존된다', () => {
    const kor0 = buildItems(KOR_CHECKLIST_LABELS, { 1: -3, 2: 3 });
    expect(resolveEffectiveScaleSummary('6점 (Probable)', kor0, 'kor')).toBe('0점 (Unlikely)');
    expect(resolveEffectiveScaleSummary('0점 (Unlikely)', kor0, 'kor')).toBe('0점 (Unlikely)');
    expect(resolveEffectiveScaleSummary('9점 (Probable)', undefined, 'kor')).toBe('9점 (Probable)');
    expect(resolveEffectiveScaleSummary('평가불가 (정보 부족)', kor0, 'kor')).toBe('평가불가 (정보 부족)');
    const incomplete = buildItems(KOR_CHECKLIST_LABELS, { 1: 3 }, { unanswered: [2] });
    expect(resolveEffectiveScaleSummary('3점 (Possible)', incomplete, 'kor')).toBe('미완성 (7/8문항)');
    const invalid = buildItems(KOR_CHECKLIST_LABELS, { 1: 9 });
    expect(resolveEffectiveScaleSummary('9점 (Probable)', invalid, 'kor')).toBe('미산정');
  });

  test('배지 변경 뒤 늦게 도착한 같은 문항의 메모는 바뀐 점수를 되돌리지 않으며, 빈 대상 문항은 타 대상 점수를 빌리지 않는다', () => {
    const c = makeSinglePairCase({ lockCase: true });
    const afterBadge = applyEvalSummaryPatch(c, {}, {
      caseId: c.id,
      target: { kind: 'pair', pairKey: pairKey(RASH, DRUG_B) },
      action: { kind: 'badge', scale: 'naranjo', slot: 1, state: 'ok', score: 1 },
    });
    const afterLateMemo = applyEvalSummaryPatch(afterBadge, {}, {
      caseId: c.id,
      target: { kind: 'pair', pairKey: pairKey(RASH, DRUG_B) },
      action: { kind: 'note', scale: 'naranjo', slot: 1, note: '늦은 메모' },
    });
    expect(pairBOf(afterLateMemo.evalSummary).naranjoItems?.[0]).toMatchObject({ state: 'ok', score: 1, note: '늦은 메모', locked: true });

    const sparsePair = makeSinglePairCase({ lockCase: true });
    sparsePair.evalSummary.pairEvals![0].korItems = [];
    const afterSparseMemo = applyEvalSummaryPatch(sparsePair, {}, {
      caseId: sparsePair.id,
      target: { kind: 'pair', pairKey: pairKey(RASH, DRUG_B) },
      action: { kind: 'note', scale: 'kor', slot: 1, note: '빈 쌍 메모' },
    });
    expect(pairBOf(afterSparseMemo.evalSummary).korItems?.[0]).toMatchObject({ score: 0, unanswered: true, note: '빈 쌍 메모', locked: true });
    expect(afterSparseMemo.evalSummary.korItems?.[0].score).toBe(-3);
  });
});

describe('증상 C: 같은 메모·값이어도 행 순서와 무관하게 사례 잠금과 쌍 잠금이 독립 보존된다', () => {
  test.each([
    ['kor', false, 'same'],
    ['kor', true, 'same'],
    ['naranjo', false, 'same'],
    ['naranjo', true, 'same'],
    ['naranjo', false, 'different'],
  ] as const)('%s / 역순=%s / 메모=%s', async (scale, reverse, mode) => {
    vi.spyOn(tauriClinical, 'evaluateCausalitySafe').mockResolvedValue(null);
    const itemsKey = scale === 'kor' ? 'korItems' : 'naranjoItems';
    const base = makeTieCase(reverse);
    const memo = '사례 메모';
    const pairMemo = mode === 'same' ? memo : '쌍 메모';
    base.evalSummary[itemsKey]![0] = { ...base.evalSummary[itemsKey]![0], note: memo, locked: true };
    const b = pairBOf(base.evalSummary);
    b[itemsKey]![0] = { ...b[itemsKey]![0], note: pairMemo, locked: true };

    const rep = choosePairWho(base, b.id, PROBABLE);
    expect(uniqueRepresentativePair(rep.evalSummary.pairEvals)?.drug).toBe(DRUG_B);
    const back = choosePairWho(rep, b.id, null);
    expect(uniqueRepresentativePair(back.evalSummary.pairEvals)).toBeNull();

    const unrelated = { ...back, detail: `${back.detail} 무관한 메모 추가.` };
    const [reopened] = parseSavedCases([JSON.stringify(unrelated)], DEFAULT_REPORT_CONFIG);
    const recalc = await applyCaseCausalityFromFacts(reopened, 'clinical', DEFAULT_REPORT_CONFIG);

    for (const stage of [back, reopened, recalc]) {
      expect(stage.evalSummary[itemsKey]?.[0]).toMatchObject({ note: memo, locked: true });
      expect(pairBOf(stage.evalSummary)[itemsKey]?.[0]).toMatchObject({ note: pairMemo, locked: true });
    }
  });
});
