import { act, cleanup, fireEvent, render, renderHook, screen } from '@testing-library/react';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { A4AdrTable } from '../components/a4/A4AdrTable';
import { EvaluationModal } from '../components/modals/EvaluationModal';
import { KorItemList, NaranjoItemList, PairEvalGrid } from '../components/PairEvalDetail';
import { VerificationSummaryCard } from '../components/rightpanel/VerificationSummaryCard';
import { createBlankCase, DEFAULT_REPORT_CONFIG } from '../data/seedCases';
import { KOR_CHECKLIST_LABELS, NARANJO_CHECKLIST_LABELS } from '../domain/causalityScoring';
import { conflictTargetSignature, reconcileOpinionCausality } from '../domain/evalChecklistOpinion';
import { resolveEffectiveScaleSummary } from '../domain/scaleTotal';
import type { AdrCase } from '../types/adr';
import { rebuildCaseTexts } from '../utils/ruleEngine';
import { recheckGrades, type RecheckPair } from '../workspace/ai/gradeRecheck';
import { namesOldGrade } from '../workspace/ai/gradeRecheckOpinion';
import { applyReviewCausalityGuardrails } from '../workspace/ai/reviewCausalityGuard';
import { resolveDisplayedCausalityConflicts } from '../workspace/ai/reviewVerification';
import { useReviewVerification } from '../workspace/ai/useReviewVerification';
import { parseSavedCases } from '../workspace/workspaceBootstrap';

afterEach(() => { cleanup(); });

const makeItems = (labels: readonly string[], scores: Record<number, number>, unansweredIdx: number[] = []) =>
  labels.map((label, i) => {
    const isUnanswered = unansweredIdx.includes(i);
    const score = scores[i + 1] ?? 0;
    return {
      label,
      state: isUnanswered ? ('na' as const) : score > 0 ? ('ok' as const) : score < 0 ? ('no' as const) : ('na' as const),
      score: isUnanswered ? 0 : score,
      note: isUnanswered ? '' : '합성 근거',
      ...(isUnanswered ? { unanswered: true } : {}),
    };
  });

describe('PR #252 결함 A: 같은 쌍·척도 복수 충돌의 1:1 표시·적용·되돌리기·재적용', () => {
  const mixedEvalSummary = (): AdrCase['evalSummary'] => {
    const base = createBlankCase();
    return {
      ...base.evalSummary,
      who: 'Possible (가능함)',
      pairEvals: [
        { id: 'p1', drug: '아목시실린', term: '발진', who: 'Possible (가능함)', kor: '미평가', naranjo: '미평가', ctcae: '', sae: '', outcome: '' },
        { id: 'p2', drug: '세파클러', term: '구토', who: 'Unlikely (가능성 적음)', kor: '미평가', naranjo: '미평가', ctcae: '', sae: '', outcome: '' },
      ],
    };
  };

  test('서로 다른 2문장 중 1건만 적용하면 적용 1건·남은 1건으로 표시되고 되돌리기·재적용이 일관된다', () => {
    const evalSummary = mixedEvalSummary();
    const before = '아목시실린 발진: WHO-UMC 기준 Probable입니다. 아목시실린 발진은 경과를 볼 때 WHO-UMC Probable 가능성이 있습니다.';
    const applied = reconcileOpinionCausality(before, evalSummary, { apply: true });
    expect(applied.conflicts).toHaveLength(2);
    expect(applied.conflicts.map((c) => c.applied)).toEqual([true, false]);

    const displayed = resolveDisplayedCausalityConflicts(applied.conflicts, { opinion: applied.opinion, evalSummary });
    expect(displayed).toHaveLength(2);
    expect(displayed.map((c) => c.applied)).toEqual([true, false]);
    expect(displayed[0].sentence).toContain('기준 Probable입니다.');
    expect(displayed[1].sentence).toContain('경과를 볼 때');

    const summary = {
      caseId: 'c1',
      source: 'single' as const,
      violations: [],
      questions: [],
      repullHits: [],
      blockedRowKeys: [],
      causalityConflicts: applied.conflicts,
    };
    const { rerender } = render(
      <VerificationSummaryCard
        summary={summary}
        curCase={{ ...createBlankCase(), id: 'c1', opinion: applied.opinion, evalSummary }}
      />,
    );
    expect(screen.getByText('검토의견 등급 표기 확인 1건')).toBeTruthy();
    fireEvent.click(screen.getByText('상세 내용 보기'));
    expect(screen.getByText(/\(적용됨\)/)).toBeTruthy();
    expect(screen.getByText(/\(직접 확인 필요\)/)).toBeTruthy();

    // 되돌리기 후에는 두 문장 모두 미적용으로 복구된다.
    rerender(
      <VerificationSummaryCard
        summary={summary}
        curCase={{ ...createBlankCase(), id: 'c1', opinion: before, evalSummary }}
      />,
    );
    expect(screen.getByText('검토의견 등급 표기 확인 2건')).toBeTruthy();

    // 화면 재진입(언마운트 후 재렌더링) 시에도 적용 상태가 유지된다.
    cleanup();
    render(
      <VerificationSummaryCard
        summary={summary}
        curCase={{ ...createBlankCase(), id: 'c1', opinion: applied.opinion, evalSummary }}
      />,
    );
    expect(screen.getByText('검토의견 등급 표기 확인 1건')).toBeTruthy();
  });

  test('동일한 2문장 중 첫 문장만 적용·되돌리기·재적용해도 1:1 개수와 위치가 정확히 보존된다', () => {
    const evalSummary = mixedEvalSummary();
    const before = '아목시실린 발진: WHO-UMC 기준 Probable입니다. 아목시실린 발진: WHO-UMC 기준 Probable입니다.';
    const detected = reconcileOpinionCausality(before, evalSummary, { apply: false });
    expect(detected.conflicts).toHaveLength(2);
    const firstSig = conflictTargetSignature(detected.conflicts[0]);
    const appliedOne = reconcileOpinionCausality(before, evalSummary, { apply: true, allowedTargetSignatures: new Set([firstSig]) });
    expect(appliedOne.conflicts.map((c) => c.applied)).toEqual([true, false]);

    // 적용 직후: 첫 문장은 적용됨, 둘째 문장은 미해결 1건.
    const displayedAfterOne = resolveDisplayedCausalityConflicts(appliedOne.conflicts, { opinion: appliedOne.opinion, evalSummary });
    expect(displayedAfterOne.map((c) => c.applied)).toEqual([true, false]);
    expect(displayedAfterOne[0].spanStart).not.toBe(displayedAfterOne[1].spanStart);

    // 앞 문장을 되돌린 경우: 두 위치 모두 서로 다른 spanStart로 미적용 복구된다.
    const displayedUndo = resolveDisplayedCausalityConflicts(appliedOne.conflicts, { opinion: before, evalSummary });
    expect(displayedUndo.map((c) => c.applied)).toEqual([false, false]);
    expect(new Set(displayedUndo.map((c) => c.spanStart)).size).toBe(2);

    // 두 번째 문장까지 적용하는 훅 흐름.
    let state: AdrCase = { ...createBlankCase(), id: 'c_same', opinion: appliedOne.opinion, showOpinion: true, evalSummary };
    const updateCaseById = vi.fn((_id: string, updater: (prev: AdrCase) => AdrCase) => { state = updater(state); });
    const hook = renderHook(() => useReviewVerification({
      getCaseById: () => state,
      updateCaseById,
      showToast: vi.fn(),
    }));
    act(() => {
      hook.result.current.setReviewVerification({
        caseId: 'c_same',
        source: 'single',
        violations: [],
        questions: [],
        repullHits: [],
        blockedRowKeys: [],
        causalityConflicts: appliedOne.conflicts,
      });
    });
    act(() => { hook.result.current.applyReviewCausalityFix('c_same'); });
    expect(state.opinion.match(/Probable/g)).toBeNull();
    expect(state.opinion.match(/Possible/g)).toHaveLength(2);
    expect(hook.result.current.reviewVerification?.causalityConflicts.every((c) => c.applied)).toBe(true);
  });

  test('앞 문장 길이 변경으로 위치가 이동한 되돌림도 1:1 매칭하고 무관한 문장을 훔치지 않는다', () => {
    const evalSummary = mixedEvalSummary();
    const movedBefore = '참고 문장입니다. 아목시실린 발진: WHO-UMC 기준 Probable입니다. 아목시실린 발진은 경과를 볼 때 WHO-UMC Probable 가능성이 있습니다.';
    const orig = '아목시실린 발진: WHO-UMC 기준 Probable입니다. 아목시실린 발진은 경과를 볼 때 WHO-UMC Probable 가능성이 있습니다.';
    const applied = reconcileOpinionCausality(orig, evalSummary, { apply: true });
    // 문장이 실제로 바뀌어 남은 미해결 항목만 있는 상태에서는 applied 항목이 남의 문장을 훔치지 않는다.
    const stillApplied = resolveDisplayedCausalityConflicts(applied.conflicts, { opinion: applied.opinion, evalSummary });
    expect(stillApplied.map((c) => c.applied)).toEqual([true, false]);

    // movedBefore처럼 문장 내용이 그대로 살아 있으면(실제 되돌리기) 위치가 달라도 재노출한다.
    const reopened = resolveDisplayedCausalityConflicts(applied.conflicts, { opinion: movedBefore, evalSummary });
    expect(reopened.map((c) => c.applied)).toEqual([false, false]);
    expect(new Set(reopened.map((c) => c.spanStart)).size).toBe(2);
  });
});

describe('PR #252 결함 B: 다중 쌍에서 미변경 쌍의 정상 등급 보존', () => {
  const pairA: RecheckPair = {
    drug: '합성약 A',
    term: '발진',
    who: 'Probable',
    korItems: makeItems(KOR_CHECKLIST_LABELS, { 1: 3 }),
    naranjoItems: makeItems(NARANJO_CHECKLIST_LABELS, { 2: 2 }),
  };
  const pairB: RecheckPair = {
    drug: '합성약 B',
    term: '두통',
    who: 'Probable',
    korItems: makeItems(KOR_CHECKLIST_LABELS, { 1: 3, 2: 3 }),
    naranjoItems: makeItems(NARANJO_CHECKLIST_LABELS, { 2: 2, 3: 1 }),
  };
  const rows = (drugs: string[], terms: string[]) => ({
    adrRows: terms.map((term) => ({ term, startDate: '', endDate: '', outcome: '알 수 없음', sae: '', action: '' })) as never,
    suspectRows: drugs.map((drug) => ({ drug, startDate: '', endDate: '', action: '투여중지', rechallenge: '' })) as never,
    concomRows: [] as never,
  });

  test('A만 Possible로 하향되고 이미 A가 Possible·B가 Probable이면 opinionFix를 호출하지 않는다', async () => {
    const opinion = '합성약 A 발진: WHO-UMC Possible입니다. 합성약 B 두통: WHO-UMC Probable입니다.';
    const ask = vi.fn(async () => JSON.stringify({
      pairs: [
        { drug: '합성약 A', reaction: '발진', check: 'ok', who: 'Possible' },
        { drug: '합성약 B', reaction: '두통', check: 'ok', who: 'Probable' },
      ],
    }));
    const out = await recheckGrades({
      source: '합성약 A와 합성약 B 복용.',
      rows: rows(['합성약 A', '합성약 B'], ['발진', '두통']),
      evaluator: createBlankCase(),
      pairs: [pairA, pairB],
      opinion,
      ask,
    });
    expect(ask).toHaveBeenCalledTimes(1);
    expect(out.opinion).toBe(opinion);
    expect(out.opinionEvents?.map((e) => e.kind)).toEqual(['reason_check_after_grade_change']);
  });

  test('A 수리가 성공하면 B의 정상 Probable 때문에 opinion_fix_incomplete가 남지 않는다', async () => {
    const opinion = '합성약 A 발진: WHO-UMC Probable입니다. 합성약 B 두통: WHO-UMC Probable입니다.';
    const ask = vi.fn(async (_prompt: string, kind?: string) => (
      kind === 'opinion'
        ? JSON.stringify({ sentences: [{ before: '합성약 A 발진: WHO-UMC Probable입니다.', after: '합성약 A 발진: WHO-UMC Possible입니다.' }] })
        : JSON.stringify({
            pairs: [
              { drug: '합성약 A', reaction: '발진', check: 'ok', who: 'Possible' },
              { drug: '합성약 B', reaction: '두통', check: 'ok', who: 'Probable' },
            ],
          })
    ));
    const out = await recheckGrades({
      source: '합성약 A와 합성약 B 복용.',
      rows: rows(['합성약 A', '합성약 B'], ['발진', '두통']),
      evaluator: createBlankCase(),
      pairs: [pairA, pairB],
      opinion,
      ask,
    });
    expect(ask).toHaveBeenCalledTimes(2);
    expect(out.opinion).toBe('합성약 A 발진: WHO-UMC Possible입니다. 합성약 B 두통: WHO-UMC Probable입니다.');
    expect(out.opinionEvents ?? []).toEqual([]);
  });

  test('한 약에 증상 둘·여러 약에 같은 증상·주어 생략·타 척도·무관 문맥에서 정확히 판정한다', () => {
    // 한 약에 증상 둘
    expect(namesOldGrade(
      '합성약 A 발진: WHO-UMC Possible입니다. 합성약 A 간수치상승: WHO-UMC Probable입니다.',
      [{ drug: '합성약 A', term: '발진', from: 'Probable', to: 'Possible' }],
      [{ drug: '합성약 A', term: '발진', who: 'Possible' }, { drug: '합성약 A', term: '간수치상승', who: 'Probable' }],
    )).toBe(false);

    // 여러 약에 같은 증상
    expect(namesOldGrade(
      '합성약 A 발진: WHO-UMC Possible입니다. 합성약 B 발진: WHO-UMC Probable입니다.',
      [{ drug: '합성약 A', term: '발진', from: 'Probable', to: 'Possible' }],
      [{ drug: '합성약 A', term: '발진', who: 'Possible' }, { drug: '합성약 B', term: '발진', who: 'Probable' }],
    )).toBe(false);

    // 주어 생략: 미변경 쌍·제3 등급(Unlikely) 잔류 시 보류(false), 모든 쌍이 동일 출발→도착 이동 시 true
    const omitted = 'WHO-UMC Probable입니다.';
    expect(namesOldGrade(
      omitted,
      [{ drug: '합성약 A', term: '발진', from: 'Probable', to: 'Possible' }],
      [{ drug: '합성약 A', term: '발진', who: 'Possible' }, { drug: '합성약 B', term: '발진', who: 'Probable' }],
    )).toBe(false);
    expect(namesOldGrade(
      omitted,
      [{ drug: '합성약 A', term: '발진', from: 'Probable', to: 'Possible' }],
      [{ drug: '합성약 A', term: '발진', who: 'Possible' }, { drug: '합성약 B', term: '발진', who: 'Unlikely' }],
    )).toBe(false);
    expect(namesOldGrade(
      omitted,
      [
        { drug: '합성약 A', term: '발진', from: 'Probable', to: 'Possible' },
        { drug: '합성약 B', term: '발진', from: 'Probable', to: 'Possible' },
      ],
      [{ drug: '합성약 A', term: '발진', who: 'Possible' }, { drug: '합성약 B', term: '발진', who: 'Possible' }],
    )).toBe(true);

    // 타 척도 등급은 WHO 변경 대상에 포함하지 않음
    expect(namesOldGrade(
      '합성약 A 발진: WHO-UMC Possible입니다. Naranjo 6점 (Probable)입니다. 무관한 메모 12.5mg.',
      [{ drug: '합성약 A', term: '발진', from: 'Probable', to: 'Possible' }],
      [{ drug: '합성약 A', term: '발진', who: 'Possible' }, { drug: '합성약 B', term: '발진', who: 'Unlikely' }],
    )).toBe(false);

    // 실제 A 미해결은 계속 탐지
    expect(namesOldGrade(
      '합성약 A 발진: WHO-UMC Probable입니다. 합성약 B 두통: WHO-UMC Probable입니다.',
      [{ drug: '합성약 A', term: '발진', from: 'Probable', to: 'Possible' }],
      [{ drug: '합성약 A', term: '발진', who: 'Possible' }, { drug: '합성약 B', term: '두통', who: 'Probable' }],
    )).toBe(true);
  });
});

describe('PR #252 결함 C-1: 0.1.45 저장본 미응답 문항과 요약 표시 일관성', () => {
  test('불러오기·표시·평가창·동기화·재열기가 한국형 8문항·Naranjo 10문항에서 일치한다', () => {
    const korItems = makeItems(KOR_CHECKLIST_LABELS, { 1: 3 }, [7]);
    const naranjoItems = makeItems(NARANJO_CHECKLIST_LABELS, { 2: 2 }, [9]);
    const base = createBlankCase();
    const legacyCase: AdrCase = {
      ...base,
      id: 'legacy_0145',
      isBlank: false,
      adrRows: [{ term: '발진', startDate: '2026-01-02', endDate: '', timeNote: '', outcome: '', sae: '', action: '', meddra: '' }],
      evalSummary: {
        ...base.evalSummary,
        who: 'Possible (가능함)',
        kor: '3점 (Possible)',
        naranjo: '2점 (Possible)',
        korItems,
        naranjoItems,
        pairEvals: [{
          id: 'p1',
          drug: '합성약 A',
          term: '발진',
          who: 'Possible (가능함)',
          kor: '3점 (Possible)',
          naranjo: '2점 (Possible)',
          korItems,
          naranjoItems,
          ctcae: '',
          sae: '',
          outcome: '',
        }],
      },
    };

    const [loaded] = parseSavedCases([JSON.stringify(legacyCase)], DEFAULT_REPORT_CONFIG);
    const pair = loaded.evalSummary.pairEvals![0];
    render(
      <>
        <PairEvalGrid pe={pair} />
        <KorItemList items={pair.korItems} />
        <NaranjoItemList items={pair.naranjoItems} />
        <A4AdrTable
          curCase={loaded}
          onUpdateCase={vi.fn()}
          pairEvals={loaded.evalSummary.pairEvals!}
          expandedAdrEval={null}
          setExpandedAdrEval={vi.fn()}
          evalTools={{ who: false, kor: true, naranjo: false, ctcae: false }}
        />
      </>,
    );
    expect(screen.getAllByText(/미완성/).length).toBeGreaterThanOrEqual(4);
    expect(screen.queryByText('3점 (Possible)')).toBeNull();
    expect(screen.queryByText('2점 (Possible)')).toBeNull();

    cleanup();
    render(
      <EvaluationModal
        curCase={loaded}
        evalTab="kor"
        setEvalTab={vi.fn()}
        onToast={vi.fn()}
        onClose={vi.fn()}
      />,
    );
    expect(screen.getByText(/미완성 \(7\/8문항\)/)).toBeTruthy();

    const rec = reconcileOpinionCausality('한국형 3점 (Possible). Naranjo 2점 (Possible).', loaded.evalSummary, { apply: false });
    expect(rec.conflicts.map((c) => c.expected)).toEqual(['미완성 (7/8문항)', '미완성 (9/10문항)']);

    // 문항 없는 구형 요약·유효 0점·범위 밖 점수는 정확히 구분한다.
    expect(resolveEffectiveScaleSummary('9점 (Probable)', undefined, 'kor')).toBe('9점 (Probable)');
    const zeroKor = makeItems(KOR_CHECKLIST_LABELS, {});
    expect(resolveEffectiveScaleSummary('0점 (Unlikely)', zeroKor, 'kor')).toBe('0점 (Unlikely)');
    const invalidKor = makeItems(KOR_CHECKLIST_LABELS, { 1: 99 });
    expect(resolveEffectiveScaleSummary('99점 (Certain)', invalidKor, 'kor')).toBe('미산정');
  });
});

describe('PR #252 결함 C-2: 실제 제품 경로에서의 사용자 직접 편집 의견 보존', () => {
  test('customOpinionEdited=true일 때 rebuildCaseTexts와 혼합 쌍 applyReviewCausalityGuardrails는 원문을 덮어쓰지 않는다', () => {
    const base = createBlankCase();
    const userOpinion = '사용자 직접 작성 의견: 아목시실린 발진 WHO-UMC Probable로 확인함.';
    const edited: AdrCase = {
      ...base,
      id: 'user_edit_keep',
      isBlank: false,
      opinion: userOpinion,
      customOpinionEdited: true,
      evalSummary: {
        ...base.evalSummary,
        who: 'Possible (가능함)',
        pairEvals: [
          { id: 'p1', drug: '아목시실린', term: '발진', who: 'Possible (가능함)', kor: '미평가', naranjo: '미평가', ctcae: '', sae: '', outcome: '' },
          { id: 'p2', drug: '세파클러', term: '구토', who: 'Unlikely (가능성 적음)', kor: '미평가', naranjo: '미평가', ctcae: '', sae: '', outcome: '' },
        ],
      },
    };
    const rebuilt = rebuildCaseTexts(edited, DEFAULT_REPORT_CONFIG, false);
    expect(rebuilt.opinion).toBe(userOpinion);

    const warnings = new Set<string>();
    const guarded = applyReviewCausalityGuardrails(edited, [], warnings);
    expect(guarded.working.opinion).toBe(userOpinion);
    expect(guarded.conflicts.length).toBeGreaterThan(0);
    expect(warnings.size).toBeGreaterThan(0);
  });
});

test('완결 문항의 유효 0점으로 대조하고 여러 줄 인용은 바꾸지 않는다', () => {
  const summary = { ...createBlankCase().evalSummary, kor: '12점 (Certain)',
    korItems: makeItems(KOR_CHECKLIST_LABELS, {}), naranjo: '6점 (Probable)' };
  const correct = '한국형 0점 (Unlikely).';
  const quote = '"이전 평가 기록입니다.\nNaranjo 3점 (Possible).\n"';
  expect.soft(reconcileOpinionCausality(correct, summary, { apply: true }).conflicts).toEqual([]);
  expect.soft(reconcileOpinionCausality(quote, summary, { apply: true }).opinion).toBe(quote);
  expect(reconcileOpinionCausality('Naranjo 3점 (Possible).', summary, { apply: true }).opinion)
    .toBe('Naranjo 6점 (Probable).');
});

test('표를 다시 고치면 이전 동기화 기록과 새 충돌을 구별하고 직접 해결한 경고는 제거한다', () => {
  const evalSummary = { ...createBlankCase().evalSummary, who: 'Possible' };
  const original = 'WHO-UMC Probable로 판단한다.';
  const result = reconcileOpinionCausality(original, evalSummary, { apply: true });
  expect(result.conflicts[0]?.applied).toBe(true);
  const changed = { opinion: result.opinion, evalSummary: { ...evalSummary, who: 'Unlikely' } };
  const shown = resolveDisplayedCausalityConflicts(result.conflicts, changed);
  expect.soft(shown.filter(c => !c.applied).map(c => c.expected)).toEqual(['Unlikely']);
  const manual = reconcileOpinionCausality(original, evalSummary, { apply: false });
  expect(resolveDisplayedCausalityConflicts(manual.conflicts, { opinion: result.opinion, evalSummary })).toEqual([]);
});
