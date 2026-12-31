import { fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { EvaluationModal } from '../components/modals/EvaluationModal';
import { createBlankCase, DEFAULT_REPORT_CONFIG } from '../data/seedCases';
import { KOR_CHECKLIST_LABELS, NARANJO_CHECKLIST_LABELS } from '../domain/causalityScoring';
import { representativePair, uniqueRepresentativePair } from '../domain/gradeStatus';
import * as tauriClinical from '../services/tauri/clinical';
import type { AdrCase, CausalityChecklistItem, EditQuestionItem, PairEval } from '../types/adr';
import { applyCaseCausalityFromFacts } from '../workspace/caseCausality';
import { pairKey } from '../workspace/pairEvaluation';
import {
  applyEvalSummaryPatch,
  choosePairWho,
  editableChecklistTargetPair,
  resolveModalChecklistItems,
  type ChecklistItemEditMeta,
} from '../workspace/whoChoice';
import { parseSavedCases } from '../workspace/workspaceBootstrap';

afterEach(() => {
  vi.restoreAllMocks();
});

const PROBABLE = 'Probable (상당히 확실함)';
const POSSIBLE = 'Possible (가능함)';
const DRUG_A = '합성약 A';
const DRUG_B = '합성약 B';
const RASH = '발진';
const URTICARIA = '두드러기';
const A_N3_AI_REASON = '완전 중단 후 호전';
const A_N3_FIXED_REASON = '평가자 답변 반영 (중단 후 호전 없음)';
const B_N3_REASON = '특이 길항제 투여 후 호전 — B 고유 메모';
const B_N1_EDITED_MEMO = 'B 1번 메모만 단독 수정';
const A_K2_AI_REASON = '완전 중단 후 호전 (한국형)';
const A_K2_FIXED_REASON = '평가자 답변 반영 (중단 후 호전 없음)';
const B_K2_REASON = '용량 감량 후 호전 — B 한국형 고유 메모';

function makeChecklist(
  labels: readonly string[],
  scores: Record<number, number>,
  opts?: { notes?: Record<number, string>; locked?: number[]; unanswered?: number[] },
): CausalityChecklistItem[] {
  return labels.map((label, idx) => {
    const slot = idx + 1;
    const score = scores[slot] ?? 0;
    const isUnanswered = opts?.unanswered?.includes(slot);
    const isLocked = opts?.locked?.includes(slot);
    return {
      label,
      state: isUnanswered ? 'na' : score > 0 ? 'ok' : score < 0 ? 'no' : 'na',
      score: isUnanswered ? 0 : score,
      note: isUnanswered ? 'AI 미응답' : (opts?.notes?.[slot] ?? '합성 AI 근거'),
      ...(isUnanswered ? { unanswered: true } : {}),
      ...(isLocked ? { locked: true } : {}),
    };
  });
}

function pairByDrug(c: AdrCase, drug: string, term = RASH): PairEval {
  const found = c.evalSummary.pairEvals?.find((pair) => pair.drug === drug && pair.term === term);
  if (!found) throw new Error(`Pair not found: ${drug} / ${term}`);
  return found;
}

function makeQuestion(targetDrug: string, targetAdr: string, id = 'q_a_stop_no'): EditQuestionItem {
  return {
    id,
    question: '완전 중단 후 호전되었나요?',
    slot: 'dechallenge',
    status: 'answered',
    targetDrug,
    targetAdr,
    selectedOption: '아니오',
    answerValue: { kind: 'dechallenge', value: 'no' },
    options: [
      { label: '예', value: '예', structuredValue: { kind: 'dechallenge', value: 'yes' } },
      { label: '아니오', value: '아니오', structuredValue: { kind: 'dechallenge', value: 'no' } },
    ],
  };
}

function makeCounterexampleCase(opts: { bLocked: boolean; reverseOrder?: boolean }): AdrCase {
  const detail = [
    '2026-10-01 합성약 A 10mg, 합성약 B 5mg 시작.',
    '2026-10-03 발진 발생.',
    '2026-10-05 합성약 A 중단(중단 후 호전 여부 미확인).',
    '2026-10-06 합성약 B 투여 유지 및 특이 길항제 투여.',
  ].join(' ');
  const bRawKor = makeChecklist(KOR_CHECKLIST_LABELS, { 1: 3, 2: 3 }, {
    notes: { 1: 'B 한국형 1번 근거', 2: B_K2_REASON },
  });
  const bRawNar = makeChecklist(NARANJO_CHECKLIST_LABELS, { 2: 2, 3: 1 }, {
    notes: { 1: 'B 1번 초기 메모', 3: B_N3_REASON },
    unanswered: [5],
  });
  const aRawKor = makeChecklist(KOR_CHECKLIST_LABELS, { 1: -2, 2: 3 }, {
    notes: { 1: 'A 한국형 1번 근거', 2: A_K2_AI_REASON },
  });
  const aRawNar = makeChecklist(NARANJO_CHECKLIST_LABELS, { 2: 2, 3: 1 }, {
    notes: { 1: 'A 1번 초기 메모', 3: A_N3_AI_REASON },
    unanswered: [4],
  });
  const pairA: PairEval = {
    id: 'ai_pair_a',
    term: RASH,
    drug: DRUG_A,
    who: PROBABLE,
    aiWho: PROBABLE,
    ruleWho: POSSIBLE,
    kor: '1점 (Doubtful)',
    naranjo: '3점 (Possible)',
    ctcae: '미평가',
    sae: '비중대',
    outcome: '알 수 없음',
    source: 'ai',
    aiKorItems: aRawKor,
    aiNaranjoItems: aRawNar,
    korItems: aRawKor,
    naranjoItems: aRawNar,
  };
  const pairB: PairEval = {
    id: 'ai_pair_b',
    term: RASH,
    drug: DRUG_B,
    who: POSSIBLE,
    aiWho: POSSIBLE,
    ruleWho: POSSIBLE,
    kor: '6점 (Probable)',
    naranjo: '3점 (Possible)',
    ctcae: '미평가',
    sae: '비중대',
    outcome: '알 수 없음',
    source: 'ai',
    aiKorItems: bRawKor,
    aiNaranjoItems: bRawNar,
    korItems: bRawKor,
    naranjoItems: makeChecklist(NARANJO_CHECKLIST_LABELS, { 2: 2, 3: 1 }, {
      notes: { 1: 'B 1번 초기 메모', 3: B_N3_REASON },
      locked: opts.bLocked ? [3] : [],
      unanswered: [5],
    }),
  };
  const pairs = opts.reverseOrder ? [pairB, pairA] : [pairA, pairB];
  return {
    ...createBlankCase(),
    id: 'synth_pair_rep_lock',
    isBlank: false,
    rawEmr: detail,
    detail,
    editQuestionItems: [makeQuestion(DRUG_A, RASH)],
    adrRows: [{
      term: RASH,
      meddra: '',
      startDate: '2026-10-03',
      endDate: '',
      timeNote: '',
      outcome: '알 수 없음',
      sae: '비중대',
      action: '',
    }],
    suspectRows: [
      {
        drug: DRUG_A,
        kpicQuery: '',
        dose: '10mg',
        doseNote: '',
        freq: 'qd',
        interval: '',
        startDate: '2026-10-01',
        endDate: '2026-10-05',
        indication: '',
        meddraCode: '',
        action: '투여중지',
        rechallenge: '모름',
        lot: '',
      },
      {
        drug: DRUG_B,
        kpicQuery: '',
        dose: '5mg',
        doseNote: '',
        freq: 'qd',
        interval: '',
        startDate: '2026-10-01',
        endDate: '',
        indication: '',
        meddraCode: '',
        action: '용량변경없음',
        rechallenge: '모름',
        lot: '',
      },
    ],
    evalSummary: {
      ...createBlankCase().evalSummary,
      who: PROBABLE,
      kor: '1점 (Doubtful)',
      naranjo: '3점 (Possible)',
      pairEvals: pairs,
    },
  };
}

function captureModalPatch(c: AdrCase, tab: 'kor' | 'naranjo', action: () => void) {
  let latest = c;
  const onUpdate = vi.fn((patch: Partial<AdrCase['evalSummary']>, _silent?: boolean, meta?: ChecklistItemEditMeta) => {
    latest = applyEvalSummaryPatch(latest, patch, meta);
  });
  const view = render(
    <EvaluationModal
      curCase={c}
      evalTab={tab}
      setEvalTab={vi.fn()}
      onUpdateEvalSummary={onUpdate}
      onToast={vi.fn()}
      onClose={vi.fn()}
    />,
  );
  action();
  view.unmount();
  return latest;
}

describe('대표 쌍 전환 시 쌍별 문항 점수·사유·잠금 격리', () => {
  test.each([
    { label: 'B 3번 미잠금', bLocked: false, reverseOrder: false },
    { label: 'B 3번 이미 수동 잠금', bLocked: true, reverseOrder: false },
    { label: '배열 순서 역전(B→A)', bLocked: false, reverseOrder: true },
  ])('$label: A 3번 정정 → A를 Possible로 내려 대표를 B로 전환 → B 1번 메모만 수정 → 저장·재열기·재계산', async ({ bLocked, reverseOrder }) => {
    vi.spyOn(tauriClinical, 'evaluateCausalitySafe').mockResolvedValue(null);

    const initial = await applyCaseCausalityFromFacts(
      makeCounterexampleCase({ bLocked, reverseOrder }),
      'clinical',
      DEFAULT_REPORT_CONFIG,
    );
    expect(representativePair(initial.evalSummary.pairEvals)?.drug).toBe(DRUG_A);
    expect(pairByDrug(initial, DRUG_A).naranjoItems?.[2]).toMatchObject({ score: 1, note: A_N3_AI_REASON });
    expect(pairByDrug(initial, DRUG_B).naranjoItems?.[2]).toMatchObject({
      score: 1,
      note: B_N3_REASON,
      ...(bLocked ? { locked: true } : {}),
    });

    const correctedA = captureModalPatch(initial, 'naranjo', () => {
      fireEvent.click(screen.getByRole('button', { name: '답변 반영 (0점)' }));
    });
    const afterACorrect = await applyCaseCausalityFromFacts(correctedA, 'clinical', DEFAULT_REPORT_CONFIG);
    expect(pairByDrug(afterACorrect, DRUG_A).naranjoItems?.[2]).toMatchObject({
      score: 0,
      locked: true,
      note: A_N3_FIXED_REASON,
    });
    expect(pairByDrug(afterACorrect, DRUG_A).aiNaranjoItems?.[2]).toMatchObject({
      score: 1,
      note: A_N3_AI_REASON,
    });
    expect(pairByDrug(afterACorrect, DRUG_B).naranjoItems?.[2]).toMatchObject({
      score: 1,
      note: B_N3_REASON,
    });

    const switched = choosePairWho(afterACorrect, pairByDrug(afterACorrect, DRUG_A).id, POSSIBLE);
    expect(representativePair(switched.evalSummary.pairEvals)?.drug).toBe(DRUG_B);
    expect(switched.evalSummary.naranjoItems?.[2]).toMatchObject({
      score: 1,
      note: B_N3_REASON,
    });

    const bModalBeforeMemo = render(
      <EvaluationModal
        curCase={switched}
        evalTab="naranjo"
        setEvalTab={vi.fn()}
        onUpdateEvalSummary={vi.fn()}
        onToast={vi.fn()}
        onClose={vi.fn()}
      />,
    );
    expect(screen.getByLabelText(`${NARANJO_CHECKLIST_LABELS[2]} 근거`)).toHaveValue(B_N3_REASON);
    bModalBeforeMemo.unmount();

    const editedBMemo = captureModalPatch(switched, 'naranjo', () => {
      fireEvent.change(screen.getByLabelText(`${NARANJO_CHECKLIST_LABELS[0]} 근거`), {
        target: { value: B_N1_EDITED_MEMO },
      });
    });

    const [reopened] = parseSavedCases([JSON.stringify(editedBMemo)], DEFAULT_REPORT_CONFIG);
    const recomputed = await applyCaseCausalityFromFacts(reopened, 'clinical', DEFAULT_REPORT_CONFIG);

    for (const stage of [editedBMemo, reopened, recomputed]) {
      const a = pairByDrug(stage, DRUG_A);
      const b = pairByDrug(stage, DRUG_B);
      expect(a.naranjoItems?.[2]).toMatchObject({ score: 0, locked: true, note: A_N3_FIXED_REASON });
      expect(a.aiNaranjoItems?.[2]).toMatchObject({ score: 1, note: A_N3_AI_REASON });
      expect(a.naranjoItems?.[3].unanswered).toBe(true);

      expect(b.naranjoItems?.[0]).toMatchObject({ note: B_N1_EDITED_MEMO, locked: true });
      expect(b.naranjoItems?.[2]).toMatchObject({ score: 1, note: B_N3_REASON });
      expect(Boolean(b.naranjoItems?.[2].locked)).toBe(bLocked);
      expect(b.aiNaranjoItems?.[2]).toMatchObject({ score: 1, note: B_N3_REASON });
      expect(b.naranjoItems?.[4].unanswered).toBe(true);
    }

    const returnedToA = choosePairWho(recomputed, pairByDrug(recomputed, DRUG_A).id, null);
    expect(representativePair(returnedToA.evalSummary.pairEvals)?.drug).toBe(DRUG_A);
    expect(pairByDrug(returnedToA, DRUG_A).naranjoItems?.[2]).toMatchObject({
      score: 0,
      locked: true,
      note: A_N3_FIXED_REASON,
    });
    expect(resolveModalChecklistItems(
      returnedToA,
      'naranjo',
      editableChecklistTargetPair(returnedToA.evalSummary.pairEvals),
    )[2]).toMatchObject({
      score: 0,
      locked: true,
      note: A_N3_FIXED_REASON,
    });
    expect(returnedToA.evalSummary.naranjoItems?.[2]).toMatchObject({
      score: 0,
      note: A_N3_FIXED_REASON,
    });
    expect(returnedToA.evalSummary.naranjoItems?.[2].locked).toBeFalsy();
    const afterReturnRecompute = await applyCaseCausalityFromFacts(returnedToA, 'clinical', DEFAULT_REPORT_CONFIG);
    expect(pairByDrug(afterReturnRecompute, DRUG_A).naranjoItems?.[2]).toMatchObject({
      score: 0,
      locked: true,
      note: A_N3_FIXED_REASON,
    });
    expect(pairByDrug(afterReturnRecompute, DRUG_B).naranjoItems?.[0]).toMatchObject({
      note: B_N1_EDITED_MEMO,
      locked: true,
    });
    expect(pairByDrug(afterReturnRecompute, DRUG_B).naranjoItems?.[2]).toMatchObject({
      score: 1,
      note: B_N3_REASON,
    });
  });

  test('별도 대조군: 대표 전환 후 B의 Naranjo 1번 배지를 변경해도 A·B의 3번은 격리 유지된다', async () => {
    vi.spyOn(tauriClinical, 'evaluateCausalitySafe').mockResolvedValue(null);
    const initial = await applyCaseCausalityFromFacts(
      makeCounterexampleCase({ bLocked: false }),
      'clinical',
      DEFAULT_REPORT_CONFIG,
    );
    const correctedA = captureModalPatch(initial, 'naranjo', () => {
      fireEvent.click(screen.getByRole('button', { name: '답변 반영 (0점)' }));
    });
    const afterACorrect = await applyCaseCausalityFromFacts(correctedA, 'clinical', DEFAULT_REPORT_CONFIG);
    const switched = choosePairWho(afterACorrect, pairByDrug(afterACorrect, DRUG_A).id, POSSIBLE);

    const toggledB1 = captureModalPatch(switched, 'naranjo', () => {
      fireEvent.click(screen.getByRole('button', { name: `${NARANJO_CHECKLIST_LABELS[0]} 판정` }));
    });
    const recomputed = await applyCaseCausalityFromFacts(toggledB1, 'clinical', DEFAULT_REPORT_CONFIG);

    expect(pairByDrug(recomputed, DRUG_A).naranjoItems?.[2]).toMatchObject({
      score: 0,
      locked: true,
      note: A_N3_FIXED_REASON,
    });
    expect(pairByDrug(recomputed, DRUG_B).naranjoItems?.[0]).toMatchObject({
      state: 'ok',
      score: 1,
      locked: true,
    });
    expect(pairByDrug(recomputed, DRUG_B).naranjoItems?.[2]).toMatchObject({
      score: 1,
      note: B_N3_REASON,
    });
    expect(Boolean(pairByDrug(recomputed, DRUG_B).naranjoItems?.[2].locked)).toBe(false);
  });

  test('동점(대표 불명확)일 때 문항 편집은 어느 쌍에도 잠금을 이동시키지 않고, 지연된 A 대상 편집도 B를 덮지 않는다', async () => {
    vi.spyOn(tauriClinical, 'evaluateCausalitySafe').mockResolvedValue(null);
    const base = makeCounterexampleCase({ bLocked: false });
    const tiedPairs: PairEval[] = base.evalSummary.pairEvals!.map((pair) => ({
      ...pair,
      who: POSSIBLE,
      aiWho: POSSIBLE,
      kor: '3점 (Possible)',
      naranjo: '3점 (Possible)',
    }));
    const tied: AdrCase = {
      ...base,
      evalSummary: { ...base.evalSummary, who: POSSIBLE, kor: '3점 (Possible)', naranjo: '3점 (Possible)', pairEvals: tiedPairs },
    };
    expect(uniqueRepresentativePair(tied.evalSummary.pairEvals)).toBeNull();

    const afterTieEdit = captureModalPatch(tied, 'naranjo', () => {
      fireEvent.change(screen.getByLabelText(`${NARANJO_CHECKLIST_LABELS[0]} 근거`), {
        target: { value: '동점 상태 메모' },
      });
    });
    expect(afterTieEdit.evalSummary.pairEvals?.every((p) => !p.naranjoItems?.some((i) => i.locked))).toBe(true);
    expect(pairByDrug(afterTieEdit, DRUG_A).naranjoItems?.[2].note).toBe(A_N3_AI_REASON);
    expect(pairByDrug(afterTieEdit, DRUG_B).naranjoItems?.[2].note).toBe(B_N3_REASON);
    expect(afterTieEdit.evalSummary.naranjoItems?.[0]).toMatchObject({
      note: '동점 상태 메모',
      locked: true,
    });

    // 지연된 A 대상 편집이 B가 대표가 된 뒤 도착해도 B와 상단 요약을 덮어쓰지 않는다.
    const switchedToB = choosePairWho(base, pairByDrug(base, DRUG_A).id, POSSIBLE);
    expect(representativePair(switchedToB.evalSummary.pairEvals)?.drug).toBe(DRUG_B);
    const staleItems = pairByDrug(switchedToB, DRUG_A).naranjoItems!.map((item, idx) => (
      idx === 2 ? { ...item, state: 'no' as const, score: 0, note: '지연된 A 3번 정정', locked: true } : item
    ));
    const afterStale = applyEvalSummaryPatch(
      switchedToB,
      { naranjoItems: staleItems, naranjo: '2점 (Possible)' },
      { targetPairKey: pairKey(RASH, DRUG_A), editedSlots: [3] },
    );
    expect(pairByDrug(afterStale, DRUG_A).naranjoItems?.[2]).toMatchObject({
      score: 0,
      locked: true,
      note: '지연된 A 3번 정정',
    });
    expect(pairByDrug(afterStale, DRUG_B).naranjoItems?.[2]).toMatchObject({
      score: 1,
      note: B_N3_REASON,
    });
    expect(afterStale.evalSummary.naranjoItems?.[2]).toMatchObject({
      score: 1,
      note: B_N3_REASON,
    });
    expect(afterStale.evalSummary.naranjoItems?.[2].locked).toBeFalsy();
  });

  test('한 약·두 증상: 대표 증상을 전환하고 다른 문항을 수정해도 서로의 3번 점수·사유·잠금이 섞이지 않는다', async () => {
    vi.spyOn(tauriClinical, 'evaluateCausalitySafe').mockResolvedValue(null);
    const detail = '2026-10-01 합성약 A 10mg 시작. 2026-10-03 발진 및 두드러기 발생. 2026-10-05 중단.';
    const rashNar = makeChecklist(NARANJO_CHECKLIST_LABELS, { 2: 2, 3: 1 }, { notes: { 3: '발진 3번 AI 근거' } });
    const urtiNar = makeChecklist(NARANJO_CHECKLIST_LABELS, { 2: 2, 3: 1 }, { notes: { 3: '두드러기 고유 3번 근거' } });
    const oneDrugTwoAdr: AdrCase = {
      ...createBlankCase(),
      id: 'synth_one_drug_two_adr',
      isBlank: false,
      rawEmr: detail,
      detail,
      editQuestionItems: [makeQuestion(DRUG_A, RASH, 'q_rash_stop_no')],
      adrRows: [
        { term: RASH, meddra: '', startDate: '2026-10-03', endDate: '', timeNote: '', outcome: '알 수 없음', sae: '비중대', action: '' },
        { term: URTICARIA, meddra: '', startDate: '2026-10-03', endDate: '', timeNote: '', outcome: '알 수 없음', sae: '비중대', action: '' },
      ],
      suspectRows: [{
        drug: DRUG_A, kpicQuery: '', dose: '10mg', doseNote: '', freq: 'qd', interval: '',
        startDate: '2026-10-01', endDate: '2026-10-05', indication: '', meddraCode: '', action: '투여중지', rechallenge: '모름', lot: '',
      }],
      evalSummary: {
        ...createBlankCase().evalSummary,
        who: PROBABLE,
        pairEvals: [
          {
            id: 'pair_rash', term: RASH, drug: DRUG_A, who: PROBABLE, aiWho: PROBABLE, ruleWho: POSSIBLE,
            kor: '1점 (Doubtful)', naranjo: '3점 (Possible)', ctcae: '미평가', sae: '비중대', outcome: '알 수 없음',
            source: 'ai', aiNaranjoItems: rashNar, naranjoItems: rashNar,
          },
          {
            id: 'pair_urti', term: URTICARIA, drug: DRUG_A, who: POSSIBLE, aiWho: POSSIBLE, ruleWho: POSSIBLE,
            kor: '6점 (Probable)', naranjo: '3점 (Possible)', ctcae: '미평가', sae: '비중대', outcome: '알 수 없음',
            source: 'ai', aiNaranjoItems: urtiNar, naranjoItems: urtiNar,
          },
        ],
      },
    };
    const initial = await applyCaseCausalityFromFacts(oneDrugTwoAdr, 'clinical', DEFAULT_REPORT_CONFIG);
    const correctedRash = captureModalPatch(initial, 'naranjo', () => {
      fireEvent.click(screen.getByRole('button', { name: '답변 반영 (0점)' }));
    });
    const switched = choosePairWho(correctedRash, pairByDrug(correctedRash, DRUG_A, RASH).id, POSSIBLE);
    expect(representativePair(switched.evalSummary.pairEvals)?.term).toBe(URTICARIA);
    const editedUrti = captureModalPatch(switched, 'naranjo', () => {
      fireEvent.change(screen.getByLabelText(`${NARANJO_CHECKLIST_LABELS[0]} 근거`), {
        target: { value: '두드러기 1번 메모' },
      });
    });
    const recomputed = await applyCaseCausalityFromFacts(editedUrti, 'clinical', DEFAULT_REPORT_CONFIG);
    expect(pairByDrug(recomputed, DRUG_A, RASH).naranjoItems?.[2]).toMatchObject({ score: 0, locked: true, note: A_N3_FIXED_REASON });
    expect(pairByDrug(recomputed, DRUG_A, URTICARIA).naranjoItems?.[0]).toMatchObject({ note: '두드러기 1번 메모', locked: true });
    expect(pairByDrug(recomputed, DRUG_A, URTICARIA).naranjoItems?.[2]).toMatchObject({ score: 1, note: '두드러기 고유 3번 근거' });
  });

  test('한국형 v2.0 동일 경로: A의 K2 정정 후 대표를 B로 전환하고 B의 K1 메모·배지를 수정해도 K2가 격리된다', async () => {
    vi.spyOn(tauriClinical, 'evaluateCausalitySafe').mockResolvedValue(null);
    const baseCase = makeCounterexampleCase({ bLocked: false });
    const withReductionAndStop: AdrCase = {
      ...baseCase,
      editQuestionItems: [
        {
          ...makeQuestion(DRUG_A, RASH, 'q_a_reduce_yes'),
          question: '감량 후 호전되었나요?',
          selectedOption: '예',
          answerValue: { kind: 'dechallenge', value: 'yes' },
          options: [
            { label: '예', value: '예', structuredValue: { kind: 'dechallenge', value: 'yes' } },
            { label: '아니오', value: '아니오', structuredValue: { kind: 'dechallenge', value: 'no' } },
          ],
        },
        makeQuestion(DRUG_A, RASH, 'q_a_stop_no'),
      ],
    };
    const initial = await applyCaseCausalityFromFacts(
      withReductionAndStop,
      'clinical',
      DEFAULT_REPORT_CONFIG,
    );
    const correctedA = captureModalPatch(initial, 'kor', () => {
      const k2Buttons = screen.getAllByRole('button', { name: /호전 없음 정정/ });
      fireEvent.click(k2Buttons[0]);
    });
    const afterACorrect = await applyCaseCausalityFromFacts(correctedA, 'clinical', DEFAULT_REPORT_CONFIG);
    expect(pairByDrug(afterACorrect, DRUG_A).korItems?.[1]).toMatchObject({
      score: -2,
      locked: true,
      note: A_K2_FIXED_REASON,
    });
    const switched = choosePairWho(afterACorrect, pairByDrug(afterACorrect, DRUG_A).id, POSSIBLE);
    expect(switched.evalSummary.korItems?.[1]).toMatchObject({ score: 3, note: B_K2_REASON });

    const editedBMemo = captureModalPatch(switched, 'kor', () => {
      fireEvent.change(screen.getByLabelText(`${KOR_CHECKLIST_LABELS[0]} 근거`), {
        target: { value: 'B 한국형 1번 단독 수정' },
      });
    });
    const toggledB1 = captureModalPatch(editedBMemo, 'kor', () => {
      fireEvent.click(screen.getByRole('button', { name: `${KOR_CHECKLIST_LABELS[0]} 판정` }));
    });
    const [reopened] = parseSavedCases([JSON.stringify(toggledB1)], DEFAULT_REPORT_CONFIG);
    const recomputed = await applyCaseCausalityFromFacts(reopened, 'clinical', DEFAULT_REPORT_CONFIG);

    expect(pairByDrug(recomputed, DRUG_A).korItems?.[1]).toMatchObject({ score: -2, locked: true, note: A_K2_FIXED_REASON });
    expect(pairByDrug(recomputed, DRUG_A).aiKorItems?.[1]).toMatchObject({ score: 3, note: A_K2_AI_REASON });
    expect(pairByDrug(recomputed, DRUG_B).korItems?.[0]).toMatchObject({ note: 'B 한국형 1번 단독 수정', locked: true });
    expect(pairByDrug(recomputed, DRUG_B).korItems?.[1]).toMatchObject({ score: 3, note: B_K2_REASON });
    expect(pairByDrug(recomputed, DRUG_B).aiKorItems?.[1]).toMatchObject({ score: 3, note: B_K2_REASON });
  });

  test('구버전 소유 불명 사례 잠금은 임의 삭제하거나 B 쌍에 복사하지 않고, 삭제된 A 쌍의 잠금도 B로 새지 않는다', async () => {
    vi.spyOn(tauriClinical, 'evaluateCausalitySafe').mockResolvedValue(null);
    const legacyCase = makeCounterexampleCase({ bLocked: false });
    const legacyLockedItem: CausalityChecklistItem = {
      label: KOR_CHECKLIST_LABELS[5],
      state: 'ok',
      score: 3,
      note: '구버전 사례 수준 잠금',
      locked: true,
    };
    const withLegacy: AdrCase = {
      ...legacyCase,
      evalSummary: {
        ...legacyCase.evalSummary,
        korItems: makeChecklist(KOR_CHECKLIST_LABELS, { 1: -2, 2: 3, 6: 3 }, {
          notes: { 6: '구버전 사례 수준 잠금' },
          locked: [6],
        }),
      },
    };
    const switched = choosePairWho(withLegacy, pairByDrug(withLegacy, DRUG_A).id, POSSIBLE);
    expect(switched.evalSummary.korItems?.[5]).toMatchObject({ score: 3, locked: true, note: '구버전 사례 수준 잠금' });
    expect(pairByDrug(switched, DRUG_B).korItems?.[5].locked).toBeFalsy();

    const editedB1 = captureModalPatch(switched, 'kor', () => {
      fireEvent.change(screen.getByLabelText(`${KOR_CHECKLIST_LABELS[0]} 근거`), {
        target: { value: 'B 1번 편집' },
      });
    });
    expect(pairByDrug(editedB1, DRUG_B).korItems?.[5].locked).toBeFalsy();
    expect(editedB1.evalSummary.korItems?.[5]).toMatchObject(legacyLockedItem);

    // 잠긴 A 쌍의 약물을 삭제하고 재계산해도 A의 잠금이 B로 새지 않는다.
    const aLocked = await applyCaseCausalityFromFacts(
      captureModalPatch(
        await applyCaseCausalityFromFacts(makeCounterexampleCase({ bLocked: false }), 'clinical', DEFAULT_REPORT_CONFIG),
        'naranjo',
        () => { fireEvent.click(screen.getByRole('button', { name: '답변 반영 (0점)' })); },
      ),
      'clinical',
      DEFAULT_REPORT_CONFIG,
    );
    const removedA: AdrCase = {
      ...aLocked,
      suspectRows: aLocked.suspectRows.filter((row) => row.drug !== DRUG_A),
    };
    const afterRemoveRecompute = await applyCaseCausalityFromFacts(removedA, 'clinical', DEFAULT_REPORT_CONFIG);
    const remainingWithDrug = afterRemoveRecompute.evalSummary.pairEvals?.filter((p) => !p.id.startsWith('off_') && p.drug) ?? [];
    expect(remainingWithDrug.map((p) => p.drug)).toEqual([DRUG_B]);
    expect(pairByDrug(afterRemoveRecompute, DRUG_B).naranjoItems?.[2]).toMatchObject({
      score: 1,
      note: B_N3_REASON,
    });
    expect(Boolean(pairByDrug(afterRemoveRecompute, DRUG_B).naranjoItems?.[2].locked)).toBe(false);
    expect(afterRemoveRecompute.evalSummary.naranjoItems?.[2]).toMatchObject({
      score: 1,
      note: B_N3_REASON,
    });
  });
});
