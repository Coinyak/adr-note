import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import React from 'react';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { EvaluationModal } from '../components/modals/EvaluationModal';
import { KorItemList, NaranjoItemList } from '../components/PairEvalDetail';
import { formatKorSummary, formatNaranjoSummary } from '../domain/causalityRules';
import { isAnsweredItem, KOR_CHECKLIST_LABELS, NARANJO_CHECKLIST_LABELS, sanitizeAndScoreAiChecklist } from '../domain/causalityScoring';
import { enrichChecklistItems, getCaseKorItems, mergeLockedChecklistItems } from '../domain/evalChecklist';
import { describeScaleTotal, SCALE_TOTAL_INCOMPLETE, SCALE_TOTAL_UNCOMPUTED, scaleTotalOf } from '../domain/scaleTotal';
import { buildWhoChecksFromKorItems } from '../domain/whoEvidence';
import { createBlankCase, DEFAULT_REPORT_CONFIG } from '../data/seedCases';
import { applyCaseCausalityFromFacts } from '../workspace/caseCausality';
import {
  applyEvalSummaryPatch,
  editableChecklistTargetPair,
  resolveModalChecklistItems,
  type ChecklistItemEditMeta,
} from '../workspace/whoChoice';
import { parseSavedCases } from '../workspace/workspaceBootstrap';
import { resolvePairScale } from '../workspace/pairScale';
import type { AdrCase, CausalityChecklistItem } from '../types/adr';

afterEach(cleanup);

const makeZeroItems = (labels: readonly string[]): CausalityChecklistItem[] =>
  labels.map((label) => ({ label, state: 'na', score: 0, note: '기록 없음(명시적 0점)' }));

describe('불완전 척도 vs 명시적 0점 vs 범위 밖 값', () => {
  test('일부 문항만 응답된 한국형/Naranjo 척도는 미완성(N/M문항)이며 총점은 null이다', () => {
    const partialKor = sanitizeAndScoreAiChecklist(
      [{ label: '1. 시간적 선후관계', state: 'ok', score: 3, note: '선후 타당' }],
      'kor',
    )!;
    const partialNar = sanitizeAndScoreAiChecklist(
      [{ label: '1. 기존 보고 여부', state: 'ok', score: 1, note: '보고 있음' }],
      'naranjo',
    )!;
    expect(describeScaleTotal(partialKor.items, 'kor')).toMatchObject({
      status: 'incomplete',
      total: null,
      answeredCount: 1,
      unansweredCount: 7,
      totalCount: 8,
    });
    expect(partialKor.total).toBeNull();
    expect(partialKor.grade).toBe('');
    expect(partialKor.summary).toBe(`${SCALE_TOTAL_INCOMPLETE} (1/8문항)`);
    expect(partialNar.summary).toBe(`${SCALE_TOTAL_INCOMPLETE} (1/10문항)`);
    expect(scaleTotalOf(partialKor.items, 'kor')).toBeNull();
  });

  test('score가 누락된 1문항(unanswered)도 완결 점수로 합산하지 않는다', () => {
    const items7of8 = KOR_CHECKLIST_LABELS.map((label, idx) => ({
      label,
      state: idx === 0 ? ('ok' as const) : ('na' as const),
      score: idx === 0 ? 3 : 0,
      note: idx === 4 ? 'AI 미응답' : '근거',
      ...(idx === 4 ? { unanswered: true } : {}),
    }));
    expect(formatKorSummary(items7of8)).toBe(`${SCALE_TOTAL_INCOMPLETE} (7/8문항)`);
  });

  test('모든 문항이 명시적 0점이면 정상 합산(0점)을 유지한다', () => {
    const korZeros = makeZeroItems(KOR_CHECKLIST_LABELS);
    const narZeros = makeZeroItems(NARANJO_CHECKLIST_LABELS);
    expect(describeScaleTotal(korZeros, 'kor')).toMatchObject({ status: 'complete', total: 0, answeredCount: 8 });
    expect(formatKorSummary(korZeros)).toBe('0점 (Unlikely)');
    expect(formatNaranjoSummary(narZeros)).toBe('0점 (Doubtful)');
  });

  test('범위 밖 비잠금 점수는 기존과 동일하게 미산정으로 표시한다', () => {
    const invalid = makeZeroItems(NARANJO_CHECKLIST_LABELS).map((item, idx) =>
      idx === 4 ? { ...item, score: -2 } : item,
    );
    expect(describeScaleTotal(invalid, 'naranjo')).toMatchObject({ status: 'invalid', total: null });
    expect(formatNaranjoSummary(invalid)).toBe(SCALE_TOTAL_UNCOMPUTED);
  });

  test('잠금·평가자 답변으로 미응답이 모두 채워지면 정상 합산으로 복원된다', () => {
    const aiItems: CausalityChecklistItem[] = KOR_CHECKLIST_LABELS.map((label, idx) => ({
      label,
      state: idx === 0 ? ('ok' as const) : ('na' as const),
      score: idx === 0 ? 3 : 0,
      note: idx === 1 ? 'AI 미응답' : '근거',
      ...(idx === 1 ? { unanswered: true } : {}),
    }));
    const emptyOverrides = {
      continued: false,
      dechallenge: 'none' as const,
      rechallenge: 'none' as const,
      alternativeCause: 'none' as const,
    };
    const stillIncomplete = resolvePairScale({
      kind: 'kor',
      aiItems,
      overrides: emptyOverrides,
      hasAiPairResponse: true,
      rule: { summary: '미평가' },
    });
    expect(stillIncomplete.summary).toBe(`${SCALE_TOTAL_INCOMPLETE} (7/8문항)`);

    const resolvedByAnswer = resolvePairScale({
      kind: 'kor',
      aiItems,
      overrides: { ...emptyOverrides, dechallenge: 'yes' },
      hasAiPairResponse: true,
      rule: { summary: '미평가' },
    });
    expect(resolvedByAnswer.summary).toBe('6점 (Probable)');

    const resolvedByLock = resolvePairScale({
      kind: 'kor',
      aiItems,
      locked: [{ label: KOR_CHECKLIST_LABELS[1], state: 'ok', score: 3, note: '수동 확정', locked: true }],
      overrides: emptyOverrides,
      hasAiPairResponse: true,
      rule: { summary: '미평가' },
    });
    expect(resolvedByLock.summary).toBe('6점 (Probable)');
  });

  test('whoEvidence는 허용 배점 범위 밖 점수를 WHO 기준표에 투영하지 않는다', () => {
    const curCase = {
      ...createBlankCase(),
      adrRows: [{ term: '발진', meddra: '', startDate: '', endDate: '', timeNote: '', outcome: '', sae: '', action: '' }],
      suspectRows: [{ drug: '합성약 P', kpicQuery: '', dose: '', doseNote: '', freq: '', interval: '', startDate: '', endDate: '', indication: '', meddraCode: '', action: '', rechallenge: '', lot: '' }],
      evalSummary: {
        ...createBlankCase().evalSummary,
        pairEvals: [{
          id: 'p1', drug: '합성약 P', term: '발진', who: 'Possible', kor: '미산정', naranjo: '미평가',
          ctcae: '미평가', sae: '', outcome: '', source: 'ai' as const,
          korItems: [{ label: KOR_CHECKLIST_LABELS[0], state: 'ok' as const, score: 5, note: '범위 밖' }],
        }],
      },
    };
    const checks = buildWhoChecksFromKorItems(curCase);
    expect(checks.Possible[0].state).toBe('na');
  });

  test('PairEvalDetail은 미완성 요약과 미응답 라벨을 0점과 구분해 렌더링한다', () => {
    const korItems: CausalityChecklistItem[] = KOR_CHECKLIST_LABELS.map((label, idx) => ({
      label,
      state: idx === 0 ? ('ok' as const) : ('na' as const),
      score: idx === 0 ? 3 : 0,
      note: idx === 0 ? '타당' : 'AI 미응답',
      ...(idx === 0 ? {} : { unanswered: true }),
    }));
    const narItems: CausalityChecklistItem[] = NARANJO_CHECKLIST_LABELS.map((label, idx) => ({
      label,
      state: idx === 0 ? ('ok' as const) : ('na' as const),
      score: idx === 0 ? 1 : 0,
      note: idx === 0 ? '타당' : 'AI 미응답',
      ...(idx === 0 ? {} : { unanswered: true }),
    }));
    render(React.createElement('div', null,
      React.createElement(KorItemList, { items: korItems }),
      React.createElement(NaranjoItemList, { items: narItems }),
    ));
    expect(screen.getByText('한국형 v2.0 문항별 점수 (미완성 · 1/8문항)')).toBeTruthy();
    expect(screen.getByText('Naranjo 문항별 점수 (미완성 · 1/10문항)')).toBeTruthy();
    expect(screen.getAllByText('미응답').length).toBe(16);
  });

  test('공식 8/10 문항 수 기준: 부분 배열·잠금 1문항도 미완성(N/M문항)으로 판정한다', () => {
    const oneKor: CausalityChecklistItem[] = [{ label: KOR_CHECKLIST_LABELS[0], state: 'ok', score: 3, note: '수동 확정', locked: true }];
    expect(describeScaleTotal(oneKor, 'kor')).toMatchObject({
      status: 'incomplete',
      total: null,
      answeredCount: 1,
      unansweredCount: 7,
      totalCount: 8,
    });
    expect(formatKorSummary(oneKor)).toBe(`${SCALE_TOTAL_INCOMPLETE} (1/8문항)`);

    const emptyOverrides = { continued: false, dechallenge: 'none' as const, rechallenge: 'none' as const, alternativeCause: 'none' as const };
    const omitted = resolvePairScale({
      kind: 'kor',
      locked: oneKor,
      overrides: emptyOverrides,
      hasAiPairResponse: true,
      rule: { summary: '미평가' },
    });
    expect(omitted.summary).toBe(`${SCALE_TOTAL_INCOMPLETE} (1/8문항)`);
  });

  test('enrichChecklistItems·mergeLockedChecklistItems·isAnsweredItem이 unanswered와 locked를 구분한다', () => {
    const raw: CausalityChecklistItem[] = KOR_CHECKLIST_LABELS.map((label, idx) => ({
      label,
      state: idx === 0 ? 'ok' : 'na',
      score: idx === 0 ? 3 : 0,
      note: idx === 0 ? '타당' : idx === 1 ? '메모만 수정' : 'AI 미응답',
      ...(idx === 1 ? { locked: true, unanswered: true } : idx > 1 ? { unanswered: true } : {}),
    }));
    const enriched = enrichChecklistItems(raw, 'kor');
    expect(enriched[0].unanswered).toBeUndefined();
    expect(enriched[1]).toMatchObject({ locked: true, unanswered: true, note: '메모만 수정' });
    expect(enriched[2].unanswered).toBe(true);
    expect(isAnsweredItem(enriched[0])).toBe(true);
    expect(isAnsweredItem(enriched[1])).toBe(false);
    expect(describeScaleTotal(enriched, 'kor')).toMatchObject({ status: 'incomplete', answeredCount: 1, unansweredCount: 7, totalCount: 8 });

    const baseAllUnanswered = KOR_CHECKLIST_LABELS.map((label) => ({ label, state: 'na' as const, score: 0, note: 'AI 미응답', unanswered: true }));
    const lockedAnswered: CausalityChecklistItem[] = [{ label: KOR_CHECKLIST_LABELS[0], state: 'ok', score: 3, note: '직접 확정', locked: true }];
    const merged = mergeLockedChecklistItems(baseAllUnanswered, lockedAnswered);
    expect(merged[0].unanswered).toBeUndefined();
    expect(merged[0].locked).toBe(true);
    expect(merged[1].unanswered).toBe(true);
  });

  test('EvaluationModal에서 1문항 변경·메모만 수정·저장 후 재열기에도 나머지 미응답은 0점으로 확정되지 않는다', () => {
    const initialKor: CausalityChecklistItem[] = KOR_CHECKLIST_LABELS.map((label, idx) => ({
      label,
      state: idx === 0 ? 'ok' : 'na',
      score: idx === 0 ? 3 : 0,
      note: idx === 0 ? '타당' : 'AI 미응답',
      ...(idx === 0 ? {} : { unanswered: true }),
    }));
    let stateCase: AdrCase = {
      ...createBlankCase(),
      id: 'incomplete_modal_case',
      isBlank: false,
      evalSummary: {
        ...createBlankCase().evalSummary,
        kor: formatKorSummary(initialKor),
        korItems: initialKor,
      },
    };
    const onUpdate = (patch: Partial<AdrCase['evalSummary']>, _silent?: boolean, meta?: ChecklistItemEditMeta) => {
      stateCase = applyEvalSummaryPatch(stateCase, patch, meta);
    };
    const { rerender } = render(React.createElement(EvaluationModal, {
      curCase: stateCase,
      evalTab: 'kor',
      setEvalTab: () => undefined,
      onUpdateEvalSummary: onUpdate,
      onToast: () => undefined,
      onClose: () => undefined,
    }));
    const modal = screen.getByTestId('eval-checklist-modal');
    expect(within(modal).getAllByText('미응답')).toHaveLength(7);

    // 2번 문항만 배지 클릭(판정 부여)
    fireEvent.click(within(modal).getByLabelText(`${KOR_CHECKLIST_LABELS[1]} 판정`));
    expect(stateCase.evalSummary.korItems?.[1].unanswered).toBeUndefined();
    expect(stateCase.evalSummary.korItems?.[1].locked).toBe(true);
    expect(stateCase.evalSummary.korItems?.[2].unanswered).toBe(true);
    expect(stateCase.evalSummary.kor).toBe(`${SCALE_TOTAL_INCOMPLETE} (2/8문항)`);

    // 3번 문항은 메모만 수정 -> locked=true, unanswered=true 유지
    rerender(React.createElement(EvaluationModal, {
      curCase: stateCase,
      evalTab: 'kor',
      setEvalTab: () => undefined,
      onUpdateEvalSummary: onUpdate,
      onToast: () => undefined,
      onClose: () => undefined,
    }));
    fireEvent.change(within(modal).getByLabelText(`${KOR_CHECKLIST_LABELS[2]} 근거`), { target: { value: '확인 대기 메모' } });
    expect(stateCase.evalSummary.korItems?.[2]).toMatchObject({ locked: true, unanswered: true, note: '확인 대기 메모' });
    expect(formatKorSummary(stateCase.evalSummary.korItems!)).toBe(`${SCALE_TOTAL_INCOMPLETE} (2/8문항)`);

    // 저장 -> 재열기 왕복 검증
    const [reopened] = parseSavedCases([JSON.stringify(stateCase)], DEFAULT_REPORT_CONFIG);
    const reopenedKor = getCaseKorItems(reopened);
    expect(reopenedKor[1].unanswered).toBeUndefined();
    expect(reopenedKor[2]).toMatchObject({ locked: true, unanswered: true, note: '확인 대기 메모' });
    expect(reopenedKor.filter((item) => item.unanswered)).toHaveLength(6);
    expect(formatKorSummary(reopenedKor)).toBe(`${SCALE_TOTAL_INCOMPLETE} (2/8문항)`);
    cleanup();
    render(React.createElement(KorItemList, { items: reopenedKor }));
    expect(screen.getAllByText('미응답')).toHaveLength(6);
  });

  test('미응답·메모만 수정 상태는 applyCaseCausalityFromFacts → 저장 → 재열기 → 재계산 왕복 후에도 0점으로 확정되지 않는다', async () => {
    const partialKor: CausalityChecklistItem[] = KOR_CHECKLIST_LABELS.map((label, idx) => ({
      label,
      state: idx === 0 ? 'ok' : 'na',
      score: idx === 0 ? 3 : 0,
      note: idx === 0 ? '타당' : idx === 1 ? '메모만 수정' : 'AI 미응답',
      ...(idx === 1 ? { locked: true, unanswered: true } : idx > 1 ? { unanswered: true } : {}),
    }));
    const partialNar: CausalityChecklistItem[] = NARANJO_CHECKLIST_LABELS.map((label, idx) => ({
      label,
      state: idx === 0 ? 'ok' : 'na',
      score: idx === 0 ? 1 : 0,
      note: idx === 0 ? '기존 보고' : idx === 1 ? '메모만 수정' : 'AI 미응답',
      ...(idx === 1 ? { locked: true, unanswered: true } : idx > 1 ? { unanswered: true } : {}),
    }));
    const sourceCase: AdrCase = {
      ...createBlankCase(),
      id: 'roundtrip_incomplete_scale',
      isBlank: false,
      detail: '합성약 X 투여 후 발진 발생. 경과 기록 없음.',
      adrRows: [{ term: '발진', meddra: '', startDate: '', endDate: '', timeNote: '', outcome: '', sae: '', action: '' }],
      suspectRows: [{ drug: '합성약 X', kpicQuery: '', dose: '', doseNote: '', freq: '', interval: '', startDate: '', endDate: '', indication: '', meddraCode: '', action: '', rechallenge: '', lot: '' }],
      evalSummary: {
        ...createBlankCase().evalSummary,
        kor: formatKorSummary(partialKor),
        korItems: partialKor,
        naranjo: formatNaranjoSummary(partialNar),
        naranjoItems: partialNar,
        pairEvals: [{
          id: 'p1',
          drug: '합성약 X',
          term: '발진',
          who: 'Possible',
          kor: formatKorSummary(partialKor),
          korItems: partialKor,
          naranjo: formatNaranjoSummary(partialNar),
          naranjoItems: partialNar,
          ctcae: '미평가',
          sae: '',
          outcome: '',
          source: 'ai' as const,
        }],
      },
    };

    const firstCalc = await applyCaseCausalityFromFacts(sourceCase, 'clinical', DEFAULT_REPORT_CONFIG);
    const [reopened] = parseSavedCases([JSON.stringify(firstCalc)], DEFAULT_REPORT_CONFIG);
    const secondCalc = await applyCaseCausalityFromFacts(reopened, 'clinical', DEFAULT_REPORT_CONFIG);

    const korAfter = secondCalc.evalSummary.pairEvals?.[0]?.korItems ?? [];
    const narAfter = secondCalc.evalSummary.pairEvals?.[0]?.naranjoItems ?? [];
    expect(korAfter).toHaveLength(8);
    expect(narAfter).toHaveLength(10);
    expect(korAfter[0].unanswered).toBeUndefined();
    expect(korAfter[1]).toMatchObject({ locked: true, unanswered: true, note: '메모만 수정' });
    expect(korAfter.filter((item) => item.unanswered)).toHaveLength(7);
    expect(narAfter[0].unanswered).toBeUndefined();
    expect(narAfter[1]).toMatchObject({ locked: true, unanswered: true, note: '메모만 수정' });
    expect(narAfter.filter((item) => item.unanswered)).toHaveLength(9);
    expect(secondCalc.evalSummary.pairEvals?.[0]?.kor).toBe(`${SCALE_TOTAL_INCOMPLETE} (1/8문항)`);
    expect(secondCalc.evalSummary.pairEvals?.[0]?.naranjo).toBe(`${SCALE_TOTAL_INCOMPLETE} (1/10문항)`);
    expect(secondCalc.evalSummary.kor).toBe(`${SCALE_TOTAL_INCOMPLETE} (1/8문항)`);
    expect(secondCalc.evalSummary.naranjo).toBe(`${SCALE_TOTAL_INCOMPLETE} (1/10문항)`);
  });

  test('Tauri(원격 Rust) 경로에서도 locked+unanswered 문항과 메모가 0점으로 확정되지 않고 미완성으로 유지된다', async () => {
    const spy = vi.spyOn(clinicalService, 'evaluateCausalitySafe').mockResolvedValue({
      policy: 'clinical',
      whoGrade: 'Possible (가능함)',
      korScore: 3,
      korGrade: 'Possible',
      korItems: KOR_CHECKLIST_LABELS.map((label, idx) => ({
        label,
        state: idx === 0 ? 'ok' : 'na',
        score: idx === 0 ? 3 : 0,
        note: 'Rust 계산값',
        locked: false,
      })),
      naranjoScore: 2,
      naranjoGrade: 'Possible',
      naranjoItems: NARANJO_CHECKLIST_LABELS.map((label, idx) => ({
        label,
        state: idx === 1 ? 'ok' : 'na',
        score: idx === 1 ? 2 : 0,
        note: 'Rust 계산값',
        locked: false,
      })),
      ctcaeSummary: 'CTCAE 미평가 · 비중대',
      emrLabelAdvice: '',
    });
    try {
      const partialKor: CausalityChecklistItem[] = KOR_CHECKLIST_LABELS.map((label, idx) => ({
        label,
        state: idx === 0 ? 'ok' : 'na',
        score: idx === 0 ? 3 : 0,
        note: idx === 1 ? '보류 메모' : '근거',
        ...(idx === 1 ? { locked: true, unanswered: true } : {}),
      }));
      const sourceCase: AdrCase = {
        ...createBlankCase(),
        id: 'tauri_incomplete_scale',
        isBlank: false,
        detail: '2026-01-01 합성약 X 투여 후 2026-01-03 발진 발생.',
        adrRows: [{ term: '발진', meddra: '', startDate: '2026-01-03', endDate: '', timeNote: '', outcome: '', sae: '', action: '' }],
        suspectRows: [{ drug: '합성약 X', kpicQuery: '', dose: '', doseNote: '', freq: '', interval: '', startDate: '2026-01-01', endDate: '', indication: '', meddraCode: '', action: '', rechallenge: '', lot: '' }],
        evalSummary: {
          ...createBlankCase().evalSummary,
          kor: formatKorSummary(partialKor),
          korItems: partialKor,
          pairEvals: [{
            id: 'p_rule',
            drug: '합성약 X',
            term: '발진',
            who: 'Possible (가능함)',
            kor: formatKorSummary(partialKor),
            korItems: partialKor,
            naranjo: '2점 (Possible)',
            ctcae: '미평가',
            sae: '',
            outcome: '',
            source: 'rule' as const,
          }],
        },
      };
      const result = await applyCaseCausalityFromFacts(sourceCase, 'clinical', DEFAULT_REPORT_CONFIG);
      expect(spy).toHaveBeenCalled();
      expect(result.evalSummary.kor).toBe(`${SCALE_TOTAL_INCOMPLETE} (7/8문항)`);
      // 구버전에서 사례 요약과 쌍에 동일한 locked 값이 이미 저장된 경우 원본을 임의로 삭제하지 않는다.
      expect(result.evalSummary.korItems?.[1]).toMatchObject({ locked: true, unanswered: true, note: '보류 메모' });
      expect(result.evalSummary.pairEvals?.[0]?.kor).toBe(`${SCALE_TOTAL_INCOMPLETE} (7/8문항)`);
      expect(result.evalSummary.pairEvals?.[0]?.korItems?.[1]).toMatchObject({ locked: true, unanswered: true, note: '보류 메모' });
      expect(resolveModalChecklistItems(
        result,
        'kor',
        editableChecklistTargetPair(result.evalSummary.pairEvals),
      )[1]).toMatchObject({ locked: true, unanswered: true, note: '보류 메모' });
    } finally {
      spy.mockRestore();
    }
  });

  test('새로 만든 쌍 잠금은 상단 요약 복사본에 locked를 남기지 않아 쌍을 지워도 사례 잠금으로 되살아나지 않는다', async () => {
    const baseKor = KOR_CHECKLIST_LABELS.map((label, idx) => ({
      label,
      state: idx === 0 ? 'ok' as const : 'na' as const,
      score: idx === 0 ? 3 : 0,
      note: idx === 1 ? 'AI 미응답' : '근거',
      ...(idx === 1 ? { unanswered: true } : {}),
    }));
    const sourceCase: AdrCase = {
      ...createBlankCase(),
      id: 'new_pair_lock_no_resurrect',
      isBlank: false,
      detail: '2026-01-01 합성약 X 투여 후 2026-01-03 발진 발생.',
      adrRows: [{ term: '발진', meddra: '', startDate: '2026-01-03', endDate: '', timeNote: '', outcome: '', sae: '', action: '' }],
      suspectRows: [{ drug: '합성약 X', kpicQuery: '', dose: '', doseNote: '', freq: '', interval: '', startDate: '2026-01-01', endDate: '', indication: '', meddraCode: '', action: '', rechallenge: '', lot: '' }],
      evalSummary: {
        ...createBlankCase().evalSummary,
        kor: formatKorSummary(baseKor),
        korItems: baseKor,
        pairEvals: [{
          id: 'p_ai',
          drug: '합성약 X',
          term: '발진',
          who: 'Possible (가능함)',
          kor: formatKorSummary(baseKor),
          korItems: baseKor,
          naranjo: '미평가',
          ctcae: '미평가',
          sae: '',
          outcome: '',
          source: 'ai' as const,
        }],
      },
    };
    const edited = applyEvalSummaryPatch(
      sourceCase,
      {},
      {
        caseId: sourceCase.id,
        target: { kind: 'pair', pairKey: '발진::합성약 x' },
        editedSlots: [2],
        action: { kind: 'note', scale: 'kor', slot: 2, note: '쌍 보류 메모' },
      },
    );
    const afterCalc = await applyCaseCausalityFromFacts(edited, 'clinical', DEFAULT_REPORT_CONFIG);
    expect(afterCalc.evalSummary.pairEvals?.[0]?.korItems?.[1]).toMatchObject({ locked: true, unanswered: true, note: '쌍 보류 메모' });
    expect(afterCalc.evalSummary.korItems?.[1].locked).toBeFalsy();

    const removedPair: AdrCase = {
      ...afterCalc,
      suspectRows: [],
      evalSummary: { ...afterCalc.evalSummary, pairEvals: [] },
    };
    const afterRemove = await applyCaseCausalityFromFacts(removedPair, 'clinical', DEFAULT_REPORT_CONFIG);
    expect(afterRemove.evalSummary.korItems?.[1]?.locked).toBeFalsy();
  });

  test('0.1.45 호환: 0점 완결·3문항 부분 배열·범위 밖 비잠금 점수가 저장·재열기·수정 후에도 올바르게 유지된다', () => {
    const zeroCase: AdrCase = {
      ...createBlankCase(),
      id: 'legacy_zero',
      isBlank: false,
      evalSummary: {
        ...createBlankCase().evalSummary,
        kor: '0점 (Unlikely)',
        korItems: makeZeroItems(KOR_CHECKLIST_LABELS),
        naranjo: '0점 (Doubtful)',
        naranjoItems: makeZeroItems(NARANJO_CHECKLIST_LABELS),
      },
    };
    const [reopenedZero] = parseSavedCases([JSON.stringify(zeroCase)], DEFAULT_REPORT_CONFIG);
    expect(formatKorSummary(getCaseKorItems(reopenedZero))).toBe('0점 (Unlikely)');

    const partialLegacy: AdrCase = {
      ...createBlankCase(),
      id: 'legacy_partial',
      isBlank: false,
      evalSummary: {
        ...createBlankCase().evalSummary,
        kor: '3점 (Possible)',
        korItems: KOR_CHECKLIST_LABELS.slice(0, 3).map((label, idx) => ({
          label, state: idx === 0 ? 'ok' : 'na', score: idx === 0 ? 3 : 0, note: '기존 0.1.45',
        })),
      },
    };
    const [reopenedPartial] = parseSavedCases([JSON.stringify(partialLegacy)], DEFAULT_REPORT_CONFIG);
    expect(formatKorSummary(getCaseKorItems(reopenedPartial))).toBe(`${SCALE_TOTAL_INCOMPLETE} (3/8문항)`);

    const invalidLegacy: AdrCase = {
      ...createBlankCase(),
      id: 'legacy_invalid',
      isBlank: false,
      evalSummary: {
        ...createBlankCase().evalSummary,
        korItems: makeZeroItems(KOR_CHECKLIST_LABELS).map((item, idx) => (idx === 0 ? { ...item, score: 9 } : item)),
      },
    };
    const [reopenedInvalid] = parseSavedCases([JSON.stringify(invalidLegacy)], DEFAULT_REPORT_CONFIG);
    expect(formatKorSummary(getCaseKorItems(reopenedInvalid))).toBe(SCALE_TOTAL_UNCOMPUTED);
  });
});
import * as clinicalService from '../services/tauri/clinical';
