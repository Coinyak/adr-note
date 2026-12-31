import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { EvaluationModal } from '../components/modals/EvaluationModal';
import { createBlankCase, DEFAULT_REPORT_CONFIG } from '../data/seedCases';
import { formatKorSummary, formatNaranjoSummary } from '../domain/causalityRules';
import { KOR_CHECKLIST_LABELS, NARANJO_CHECKLIST_LABELS } from '../domain/causalityScoring';
import { buildUnansweredChecklistItems } from '../domain/evalChecklist';
import { representativePair } from '../domain/gradeStatus';
import { isLegacySummaryNoteOnlyOverlay, resolveEffectiveScaleScore, resolveEffectiveScaleSummary, SCALE_TOTAL_INCOMPLETE } from '../domain/scaleTotal';
import type { AdrCase, CausalityChecklistItem, EvalTab, PairEval } from '../types/adr';
import { applyCaseCausalityFromFacts } from '../workspace/caseCausality';
import { buildKaersReportText } from '../workspace/kaersReportText';
import { pairKey } from '../workspace/pairEvaluation';
import {
  applyEvalSummaryPatchWithStatus,
  choosePairWho,
  resolveChecklistPresentation,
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

const clone = <T,>(v: T): T => structuredClone(v);
const pairByDrug = (c: AdrCase, drug: string) => c.evalSummary.pairEvals!.find((p) => p.drug === drug)!;
const fmt = (scale: 'kor' | 'naranjo', items: CausalityChecklistItem[]) =>
  scale === 'kor' ? formatKorSummary(items) : formatNaranjoSummary(items);
const labelsOf = (scale: 'kor' | 'naranjo') =>
  scale === 'kor' ? KOR_CHECKLIST_LABELS : NARANJO_CHECKLIST_LABELS;
const itemsKeyOf = (scale: 'kor' | 'naranjo') =>
  scale === 'kor' ? 'korItems' : 'naranjoItems';
const aiKeyOf = (scale: 'kor' | 'naranjo') =>
  scale === 'kor' ? 'aiKor' : 'aiNaranjo';
const aiItemsKeyOf = (scale: 'kor' | 'naranjo') =>
  scale === 'kor' ? 'aiKorItems' : 'aiNaranjoItems';

function makeItems(
  labels: readonly string[],
  scores: readonly number[],
  prefix: string,
): CausalityChecklistItem[] {
  return labels.map((label, i) => {
    const score = scores[i] ?? 0;
    return {
      label,
      score,
      state: score > 0 ? 'ok' : score < 0 ? 'no' : 'na',
      note: `${prefix} 원답 ${i + 1}`,
    };
  });
}

function makeCase(drugs: readonly string[] = [DRUG_A, DRUG_B]): AdrCase {
  const pairs: PairEval[] = drugs.map((drug, i) => {
    const korItems = makeItems(KOR_CHECKLIST_LABELS, [3, 3], drug);
    const naranjoItems = makeItems(NARANJO_CHECKLIST_LABELS, [0, 2, 1], drug);
    return {
      id: `synth_ep_${i}`,
      drug,
      term: RASH,
      who: POSSIBLE,
      aiWho: POSSIBLE,
      ruleWho: drug === DRUG_A ? PROBABLE : POSSIBLE,
      kor: formatKorSummary(korItems),
      naranjo: formatNaranjoSummary(naranjoItems),
      ctcae: '미평가',
      sae: '비중대',
      outcome: '알 수 없음',
      source: 'ai',
      korItems,
      naranjoItems,
      aiKorItems: clone(korItems),
      aiNaranjoItems: clone(naranjoItems),
    };
  });
  const detail = `2026-08-02 ${drugs.join(', ')} 복용 시작. 2026-08-04 발진 기록.`;
  return {
    ...createBlankCase(),
    id: 'synth_eval_edit_preservation',
    isBlank: false,
    title: 'ADR 합성 편집 보존 검사',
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
      korItems: clone(pairs[0].korItems),
      naranjoItems: clone(pairs[0].naranjoItems),
    },
  };
}

function ModalHarness({
  initial,
  initialTab,
  events,
}: {
  initial: AdrCase;
  initialTab: EvalTab;
  events: { saves: number; toasts: number; recomputes: number; rejected: number };
}) {
  const [curCase, setCurCase] = useState(initial);
  const [tab, setTab] = useState<EvalTab>(initialTab);
  const onUpdate = (patch: Partial<AdrCase['evalSummary']>, silent?: boolean, meta?: ChecklistItemEditMeta) => {
    const res = applyEvalSummaryPatchWithStatus(curCase, patch, meta);
    if (res.status === 'rejected') {
      events.rejected += 1;
      return;
    }
    if (res.status === 'unchanged') return;
    setCurCase(res.next);
    events.saves += 1;
    if (!silent) {
      events.toasts += 1;
      if ('korItems' in patch || 'naranjoItems' in patch || 'whoLockedFor' in patch || Boolean(meta?.action)) {
        events.recomputes += 1;
      }
    }
  };
  return (
    <>
      <button type="button" data-testid="pick-a-rule" onClick={() => setCurCase((c) => choosePairWho(c, pairByDrug(c, DRUG_A).id, PROBABLE))}>A 규칙</button>
      <button type="button" data-testid="pick-a-ai" onClick={() => setCurCase((c) => choosePairWho(c, pairByDrug(c, DRUG_A).id, null))}>A AI</button>
      <output data-testid="harness-case">{JSON.stringify(curCase)}</output>
      <EvaluationModal curCase={curCase} evalTab={tab} setEvalTab={setTab} onUpdateEvalSummary={onUpdate} onClose={vi.fn()} />
    </>
  );
}

const readCase = () => JSON.parse(screen.getByTestId('harness-case').textContent || '{}') as AdrCase;
const kaersEvalLine = (c: AdrCase) => buildKaersReportText(c, { evalTools: ALL_TOOLS }).sections[5].text.split('\n')[0];

describe('1. 열린 평가창 편집 권한과 보고서 대표 선정 분리', () => {
  test.each(['kor', 'naranjo'] as const)(
    '%s: 무잠금 시작 → B 메모 → A 규칙 WHO → A 배지 → A AI WHO → A 2회 연속 복원은 B를 보존하고 2회차 무변화',
    (scale) => {
      const doc = makeCase([DRUG_A, DRUG_B]);
      const itemsKey = itemsKeyOf(scale);
      const labels = labelsOf(scale);
      const a = pairByDrug(doc, DRUG_A);
      const b = pairByDrug(doc, DRUG_B);
      const aScores = scale === 'kor' ? [0, 3] : [0, 0, 1];
      const bScores = scale === 'kor' ? [3, 0, 1] : [0, 2];
      a[itemsKey] = makeItems(labels, aScores, DRUG_A);
      b[itemsKey] = makeItems(labels, bScores, DRUG_B);
      a[scale] = fmt(scale, a[itemsKey]!);
      b[scale] = fmt(scale, b[itemsKey]!);
      a[aiItemsKeyOf(scale)] = clone(a[itemsKey]);
      b[aiItemsKeyOf(scale)] = clone(b[itemsKey]);
      a[aiKeyOf(scale)] = a[scale];
      b[aiKeyOf(scale)] = b[scale];
      doc.evalSummary[scale] = b[scale];
      doc.evalSummary[itemsKey] = clone(b[itemsKey]);

      const events = { saves: 0, toasts: 0, recomputes: 0, rejected: 0 };
      const { unmount } = render(<ModalHarness initial={doc} initialTab={scale} events={events} />);
      const modal = () => screen.getByTestId('eval-checklist-modal');
      expect(within(modal()).getByTestId('eval-edit-target')).toHaveTextContent(`${DRUG_B} — ${RASH}`);

      // B 1번 메모 입력
      fireEvent.change(within(modal()).getByLabelText(`${labels[0]} 근거`), { target: { value: 'B 유지' } });
      const bMemoSnapshot = clone(pairByDrug(readCase(), DRUG_B)[itemsKey]![0]);
      const bAiSnapshot = clone(pairByDrug(readCase(), DRUG_B)[aiItemsKeyOf(scale)]);
      expect(bMemoSnapshot).toMatchObject({ note: 'B 유지', locked: true });

      // A 규칙 WHO 선택 -> 창을 닫고 다시 열면 새 대표 A가 기본값 -> A 배지 편집 (kor slot 1 / naranjo slot 2)
      fireEvent.click(screen.getByTestId('pick-a-rule'));
      expect(within(modal()).getByTestId('eval-edit-target')).toHaveTextContent(`${DRUG_B} — ${RASH}`);
      const afterPickA = readCase();
      unmount();
      const modal2 = render(<ModalHarness initial={afterPickA} initialTab={scale} events={events} />);
      expect(within(modal()).getByTestId('eval-edit-target')).toHaveTextContent(`${DRUG_A} — ${RASH}`);
      const badgeIdx = scale === 'kor' ? 0 : 1;
      fireEvent.click(within(modal()).getByLabelText(`${labels[badgeIdx]} 판정`));
      expect(pairByDrug(readCase(), DRUG_A)[itemsKey]![badgeIdx].locked).toBe(true);

      // A AI WHO 복귀 (여전히 점수상 A 대표)
      fireEvent.click(screen.getByTestId('pick-a-ai'));
      expect(within(modal()).getByTestId('eval-edit-target')).toHaveTextContent(`${DRUG_A} — ${RASH}`);

      const resetBtn = within(modal()).getByRole('button', { name: /초기 판정 복원/ });
      const beforeFirst = { ...events };
      // 1회차 복원: A 복원, 보고서/KAERS 대표 즉시 B 갱신, 열린 창은 A에 고정
      fireEvent.click(resetBtn);
      const afterFirst = readCase();
      expect(events.saves).toBe(beforeFirst.saves + 1);
      expect(events.toasts).toBe(beforeFirst.toasts + 1);
      expect(events.recomputes).toBe(beforeFirst.recomputes + 1);
      expect(pairByDrug(afterFirst, DRUG_A)[itemsKey]!.some((i) => i.locked)).toBe(false);
      expect(pairByDrug(afterFirst, DRUG_B)[itemsKey]![0]).toEqual(bMemoSnapshot);
      expect(pairByDrug(afterFirst, DRUG_B)[aiItemsKeyOf(scale)]).toEqual(bAiSnapshot);
      expect(representativePair(afterFirst.evalSummary.pairEvals)?.drug).toBe(DRUG_B);
      expect(kaersEvalLine(afterFirst)).toContain(`가장 높은 쌍(${DRUG_B}`);
      expect(within(modal()).getByTestId('eval-edit-target')).toHaveTextContent(`${DRUG_A} — ${RASH}`);

      // 2회차 복원: 같은 대상 A이므로 저장/토스트/재계산 0회, B 메모/잠금 보존
      const snapAfterFirst = { ...events };
      const caseAfterFirst = clone(afterFirst);
      fireEvent.click(resetBtn);
      expect(events).toEqual(snapAfterFirst);
      expect(readCase()).toEqual(caseAfterFirst);
      expect(pairByDrug(readCase(), DRUG_B)[itemsKey]![0]).toEqual(bMemoSnapshot);

      // 명시 전환으로 B 보기 가능
      fireEvent.click(within(modal()).getByTestId('eval-edit-pair'));
      expect(within(modal()).getByTestId('eval-edit-target')).toHaveTextContent(`${DRUG_B} — ${RASH}`);
      expect(within(modal()).getByLabelText(`${labels[0]} 근거`)).toHaveValue('B 유지');

      // 창 닫고 다시 열면 새 대표 B가 기본값
      const beforeReopen = readCase();
      modal2.unmount();
      const [reopened] = parseSavedCases([JSON.stringify(beforeReopen)], DEFAULT_REPORT_CONFIG);
      expect(resolveChecklistPresentation(reopened, scale).target).toEqual({
        kind: 'pair',
        pairKey: pairKey(RASH, DRUG_B),
      });
    },
  );

  test('대표 동점 복귀 시 열린 창의 A 고정 유지, 소멸·중복·표밖·사례 전환 명령은 거절', () => {
    const doc = makeCase([DRUG_A, DRUG_B]);
    const a = pairByDrug(doc, DRUG_A);
    const b = pairByDrug(doc, DRUG_B);
    a.korItems = makeItems(KOR_CHECKLIST_LABELS, [3, 3], DRUG_A);
    b.korItems = makeItems(KOR_CHECKLIST_LABELS, [3, 3], DRUG_B);
    a.kor = formatKorSummary(a.korItems);
    b.kor = formatKorSummary(b.korItems);
    const aKey = pairKey(a.term, a.drug);

    // 명시 target A는 동점이어도 유지
    expect(resolveChecklistPresentation(doc, 'kor', { kind: 'pair', pairKey: aKey }).target).toEqual({
      kind: 'pair',
      pairKey: aKey,
    });
    // 기본값은 동점이므로 사례
    expect(resolveChecklistPresentation(doc, 'kor').target).toEqual({ kind: 'case' });

    // 삭제·중복·표밖·사례 변경 거절
    const deleted: AdrCase = { ...doc, evalSummary: { ...doc.evalSummary, pairEvals: [b] } };
    expect(applyEvalSummaryPatchWithStatus(deleted, {}, { caseId: doc.id, target: { kind: 'pair', pairKey: aKey }, action: { kind: 'reset', scale: 'kor' } }).status).toBe('rejected');
    const dup: AdrCase = { ...doc, evalSummary: { ...doc.evalSummary, pairEvals: [a, { ...a, id: 'dup_a' }] } };
    expect(applyEvalSummaryPatchWithStatus(dup, {}, { caseId: doc.id, target: { kind: 'pair', pairKey: aKey }, action: { kind: 'reset', scale: 'kor' } }).status).toBe('rejected');
    const offTable: AdrCase = { ...doc, evalSummary: { ...doc.evalSummary, pairEvals: [{ ...a, id: 'off_0_a' }] } };
    expect(applyEvalSummaryPatchWithStatus(offTable, {}, { caseId: doc.id, target: { kind: 'pair', pairKey: aKey }, action: { kind: 'reset', scale: 'kor' } }).status).toBe('rejected');
    const otherCase: AdrCase = { ...doc, id: 'other_case' };
    expect(applyEvalSummaryPatchWithStatus(otherCase, {}, { caseId: doc.id, target: { kind: 'pair', pairKey: aKey }, action: { kind: 'note', scale: 'kor', slot: 1, note: '늦은 편집' } }).status).toBe('rejected');
  });
});

describe('2. 메모만으로 미완성 문서에 낡은 총점이 살아나지 않음', () => {
  for (const scale of ['kor', 'naranjo'] as const) {
    test.each(['pair', 'case'] as const)(`${scale} %s: 마지막 미잠금 문항에 근거를 써도 미응답은 미완성으로 남는다`, async (scope) => {
      const itemsKey = itemsKeyOf(scale);
      const old = scale === 'kor' ? '12점 (Certain)' : '9점 (Definite)';
      const count = labelsOf(scale).length;
      const incomplete = `미완성 (0/${count}문항)`;
      const target = scope === 'case' ? { kind: 'case' as const } : { kind: 'pair' as const, pairKey: pairKey(RASH, DRUG_B) };
      const owner = (c: AdrCase) => scope === 'case' ? c.evalSummary : pairByDrug(c, DRUG_B);
      for (const size of [1, count]) {
        const doc = makeCase([DRUG_B]);
        const b = pairByDrug(doc, DRUG_B);
        b[aiKeyOf(scale)] = old;
        delete b[aiItemsKeyOf(scale)];
        if (scope === 'case') doc.evalSummary.pairEvals = [];
        doc.evalSummary[scale] = old;
        owner(doc)[scale] = old;
        owner(doc)[itemsKey] = buildUnansweredChecklistItems(scale).slice(0, size).map((item, i) =>
          i === 0 ? item : { ...item, locked: true, note: '기존 근거' });
        expect(resolveChecklistPresentation(doc, scale, target).summary).toBe(incomplete);
        const { next } = applyEvalSummaryPatchWithStatus(doc, {}, {
          caseId: doc.id, target, action: { kind: 'note', scale, slot: 1, note: '근거' },
        });
        expect(owner(next)[scale]).toBe(incomplete);
        expect(owner(next)[itemsKey]).toHaveLength(size);
        expect(owner(next)[itemsKey]?.[0]).toMatchObject({ note: '근거', locked: true, unanswered: true });
        const [saved] = parseSavedCases([JSON.stringify(next)], DEFAULT_REPORT_CONFIG);
        expect(resolveChecklistPresentation(saved, scale, target).summary).toBe(incomplete);
        expect(kaersEvalLine(saved)).not.toContain(old);
        if (scope === 'pair') {
          const rc = await applyCaseCausalityFromFacts(saved, 'clinical', DEFAULT_REPORT_CONFIG);
          expect(pairByDrug(rc, DRUG_B)[aiKeyOf(scale)]).toBe(old);
          expect(kaersEvalLine(rc)).toContain(incomplete);
          const reset = applyEvalSummaryPatchWithStatus(rc, {}, { caseId: rc.id, target, action: { kind: 'reset', scale } });
          expect(owner(reset.next)[scale]).toBe(incomplete);
        }
      }
    });
  }

  test.each(['kor', 'naranjo'] as const)(
    '%s: 문항 없음 vs 명시적 미응답 8/10개는 메모 입력·삭제·재열기·재계산·복원·KAERS 내내 구별됨',
    async (scale) => {
      const legacySummary = scale === 'kor' ? '12점 (Certain)' : '9점 (Definite)';
      const itemsKey = itemsKeyOf(scale);
      const aiKey = aiKeyOf(scale);
      const aiItemsKey = aiItemsKeyOf(scale);
      const labels = labelsOf(scale);
      const count = labels.length;

      const makeDoc = (explicitUnanswered: boolean) => {
        const c = makeCase([DRUG_B]);
        const b = pairByDrug(c, DRUG_B);
        b[scale] = legacySummary;
        b[aiKey] = legacySummary;
        delete b[aiItemsKey];
        if (explicitUnanswered) {
          b[itemsKey] = buildUnansweredChecklistItems(scale);
        } else {
          delete b[itemsKey];
        }
        c.evalSummary[scale] = legacySummary;
        delete c.evalSummary[itemsKey];
        return c;
      };

      const target = { kind: 'pair' as const, pairKey: pairKey(RASH, DRUG_B) };
      const docNoRows = makeDoc(false);
      const docUnanswered = makeDoc(true);

      // 구형 쌍에는 별도 AI 요약도 없을 수 있다. 재계산 전 바로 복원해도 문항 없는 원상태여야 한다.
      const legacy = makeDoc(false);
      delete pairByDrug(legacy, DRUG_B)[aiKey];
      const edited = applyEvalSummaryPatchWithStatus(legacy, {}, {
        caseId: legacy.id, target, action: { kind: 'note', scale, slot: 1, note: '임시 메모' },
      }).next;
      const restored = applyEvalSummaryPatchWithStatus(edited, {}, {
        caseId: edited.id, target, action: { kind: 'reset', scale },
      }).next;
      expect(pairByDrug(restored, DRUG_B)[scale]).toBe(legacySummary);
      expect(pairByDrug(restored, DRUG_B)[itemsKey]).toBeUndefined();
      expect(pairByDrug(restored, DRUG_B)[aiKey]).toBeUndefined();

      // 재계산 후 복원도 재계산 전 복원과 동일해야 하며, 없던 aiKor/aiNaranjo를 임의로 만들면 안 된다.
      for (const order of ['forward', 'reverse'] as const) {
        const seqSlots = order === 'forward'
          ? Array.from({ length: count }, (_, idx) => idx + 1)
          : Array.from({ length: count }, (_, idx) => count - idx);
        let cur = makeDoc(false);
        delete pairByDrug(cur, DRUG_B)[aiKey];
        for (let idx = 0; idx < seqSlots.length; idx += 1) {
          const slot = seqSlots[idx];
          cur = applyEvalSummaryPatchWithStatus(cur, {}, {
            caseId: cur.id, target, action: { kind: 'note', scale, slot, note: `${order} 메모 ${slot}` },
          }).next;
          expect(pairByDrug(cur, DRUG_B)[scale]).toBe(legacySummary);
          expect(pairByDrug(cur, DRUG_B)[itemsKey]).toHaveLength(idx + 1);
          expect(resolveChecklistPresentation(cur, scale, target).items).toHaveLength(count);
        }
        const resetBeforeRecalc = applyEvalSummaryPatchWithStatus(cur, {}, {
          caseId: cur.id, target, action: { kind: 'reset', scale },
        }).next;
        const recalcAfterMemo = await applyCaseCausalityFromFacts(cur, 'clinical', DEFAULT_REPORT_CONFIG);
        expect(pairByDrug(recalcAfterMemo, DRUG_B)[scale]).toBe(legacySummary);
        expect(pairByDrug(recalcAfterMemo, DRUG_B)[aiKey]).toBeUndefined();
        const resetAfterRecalc = applyEvalSummaryPatchWithStatus(recalcAfterMemo, {}, {
          caseId: recalcAfterMemo.id, target, action: { kind: 'reset', scale },
        }).next;
        expect(pairByDrug(resetAfterRecalc, DRUG_B)[scale]).toBe(pairByDrug(resetBeforeRecalc, DRUG_B)[scale]);
        expect(pairByDrug(resetAfterRecalc, DRUG_B)[itemsKey]).toBeUndefined();
        expect(pairByDrug(resetAfterRecalc, DRUG_B)[aiKey]).toBeUndefined();
      }

      // 메모 입력 -> 수정 -> 삭제 (단일 미응답 행 + 낡은 총점, 나머지 전부 잠긴 경우도 포함)
      for (const size of [1, count]) {
        let singleDoc = makeDoc(true);
        singleDoc.evalSummary[scale] = legacySummary;
        pairByDrug(singleDoc, DRUG_B)[itemsKey] = buildUnansweredChecklistItems(scale).slice(0, size).map((item, i) =>
          i === 0 ? item : { ...item, locked: true, note: '잠긴 근거' });
        const expectedIncomplete = `${SCALE_TOTAL_INCOMPLETE} (0/${count}문항)`;
        for (const note of ['초기 메모', '수정된 메모', '']) {
          singleDoc = applyEvalSummaryPatchWithStatus(singleDoc, {}, {
            caseId: singleDoc.id, target, action: { kind: 'note', scale, slot: 1, note },
          }).next;
          expect(pairByDrug(singleDoc, DRUG_B)[scale]).toBe(expectedIncomplete);
          expect(resolveChecklistPresentation(singleDoc, scale, target).summary).toBe(expectedIncomplete);
          expect(kaersEvalLine(singleDoc)).not.toContain(legacySummary);
        }
      }

      // 한 글자 입력 -> 전체 메모 -> 메모 삭제
      for (const note of ['가', '근거만 작성', '']) {
        const r1 = applyEvalSummaryPatchWithStatus(docNoRows, {}, { caseId: docNoRows.id, target, action: { kind: 'note', scale, slot: 1, note } });
        const r2 = applyEvalSummaryPatchWithStatus(docUnanswered, {}, { caseId: docUnanswered.id, target, action: { kind: 'note', scale, slot: 1, note } });
        expect(r1.status).toBe('applied');
        expect(r2.status).toBe('applied');
        expect(JSON.stringify(r1.next.evalSummary)).not.toBe(JSON.stringify(r2.next.evalSummary));

        // 문항 없던 자료: 원요약 유지, 표시용 전체 행 제공, 저장본은 잠금 1건만 유지
        expect(pairByDrug(r1.next, DRUG_B)[scale]).toBe(legacySummary);
        expect(pairByDrug(r1.next, DRUG_B)[itemsKey]).toHaveLength(1);
        expect(resolveChecklistPresentation(r1.next, scale).items).toHaveLength(count);
        expect(kaersEvalLine(r1.next)).toContain(legacySummary);

        // 명시적 미응답 8/10개: 0/N 미완성 유지, KAERS에 12/9점 복사 금지, 대표 비교에서 0점 미만
        const expectedIncomplete = `${SCALE_TOTAL_INCOMPLETE} (0/${count}문항)`;
        expect(pairByDrug(r2.next, DRUG_B)[scale]).toBe(expectedIncomplete);
        expect(pairByDrug(r2.next, DRUG_B)[itemsKey]).toHaveLength(count);
        expect(resolveEffectiveScaleSummary(pairByDrug(r2.next, DRUG_B)[scale], pairByDrug(r2.next, DRUG_B)[itemsKey], scale)).toBe(expectedIncomplete);
        expect(resolveEffectiveScaleScore(pairByDrug(r2.next, DRUG_B)[scale], pairByDrug(r2.next, DRUG_B)[itemsKey], scale)).toBeNull();
        expect(kaersEvalLine(r2.next)).toContain(expectedIncomplete);
        expect(kaersEvalLine(r2.next)).not.toContain(legacySummary);

        // 저장 -> 재열기 -> 재계산 2회
        const [re1] = parseSavedCases([JSON.stringify(r1.next)], DEFAULT_REPORT_CONFIG);
        const [re2] = parseSavedCases([JSON.stringify(r2.next)], DEFAULT_REPORT_CONFIG);
        const rc1 = await applyCaseCausalityFromFacts(await applyCaseCausalityFromFacts(re1, 'clinical', DEFAULT_REPORT_CONFIG), 'clinical', DEFAULT_REPORT_CONFIG);
        const rc2 = await applyCaseCausalityFromFacts(await applyCaseCausalityFromFacts(re2, 'clinical', DEFAULT_REPORT_CONFIG), 'clinical', DEFAULT_REPORT_CONFIG);
        expect(pairByDrug(rc1, DRUG_B)[scale]).toBe(legacySummary);
        expect(pairByDrug(rc1, DRUG_B)[aiKey]).toBe(legacySummary);
        expect(pairByDrug(rc2, DRUG_B)[scale]).toBe(expectedIncomplete);
        expect(pairByDrug(rc2, DRUG_B)[itemsKey]).toHaveLength(count);
        expect(kaersEvalLine(rc2)).toContain(expectedIncomplete);
        expect(kaersEvalLine(rc2)).not.toContain(legacySummary);

        // 복원 시 doc1은 문항 없는 구형 요약으로, doc2는 미완성 0/N으로 복귀
        const rs1 = applyEvalSummaryPatchWithStatus(rc1, {}, { caseId: rc1.id, target, action: { kind: 'reset', scale } });
        const rs2 = applyEvalSummaryPatchWithStatus(rc2, {}, { caseId: rc2.id, target, action: { kind: 'reset', scale } });
        expect(pairByDrug(rs1.next, DRUG_B)[itemsKey]).toBeUndefined();
        expect(pairByDrug(rs1.next, DRUG_B)[scale]).toBe(legacySummary);
        expect(pairByDrug(rs2.next, DRUG_B)[scale]).toBe(expectedIncomplete);
        expect(pairByDrug(rs2.next, DRUG_B)[itemsKey]?.some((i) => i.locked)).toBe(false);
      }

      // dcaf28de 스타일 구별 불가능 기존 기록(잠금 1개 + 미잠금 미응답 7/9개, 낡은 12/9점)은 점수 확정 금지
      const ambiguous = buildUnansweredChecklistItems(scale);
      ambiguous[0] = { ...ambiguous[0], note: '구형 메모', locked: true };
      expect(isLegacySummaryNoteOnlyOverlay(legacySummary, ambiguous, scale)).toBe(false);
      expect(resolveEffectiveScaleScore(legacySummary, ambiguous, scale)).toBeNull();
      expect(resolveEffectiveScaleSummary(legacySummary, ambiguous, scale)).toBe(`${SCALE_TOTAL_INCOMPLETE} (0/${count}문항)`);

      // 전부 미응답 문서에서 모든 행에 메모를 써도 점수가 생기지 않음
      let allMemo = docUnanswered;
      for (let slot = 1; slot <= count; slot += 1) {
        allMemo = applyEvalSummaryPatchWithStatus(allMemo, {}, {
          caseId: allMemo.id, target, action: { kind: 'note', scale, slot, note: `메모 ${slot}` },
        }).next;
      }
      expect(pairByDrug(allMemo, DRUG_B)[scale]).toBe(`${SCALE_TOTAL_INCOMPLETE} (0/${count}문항)`);
      expect(resolveEffectiveScaleScore(pairByDrug(allMemo, DRUG_B)[scale], pairByDrug(allMemo, DRUG_B)[itemsKey], scale)).toBeNull();
    },
  );
});

describe('3. 문항 식별 통합 및 비파괴 편집', () => {
  test.each(['kor', 'naranjo'] as const)(
    '%s: Q2 라벨 + 잠금 문항이 1번 메모 편집·재열기·재계산 뒤에도 보존 (쌍·사례)',
    async (scale) => {
      const itemsKey = itemsKeyOf(scale);
      const labels = labelsOf(scale);
      const expectedScore = scale === 'kor' ? 3 : 2;
      const lockedNote = '둘째 문항의 독립 근거';

      for (const scope of ['pair', 'case'] as const) {
        const doc = makeCase([DRUG_B]);
        const b = pairByDrug(doc, DRUG_B);
        const ownerItems = makeItems(labels, scale === 'kor' ? [3, 3] : [0, 2, 1], DRUG_B);
        ownerItems[1] = { ...ownerItems[1], label: `Q${ownerItems[1].label}`, locked: true, score: expectedScore, state: 'ok', note: lockedNote };
        if (scope === 'pair') {
          b[itemsKey] = clone(ownerItems);
          b[scale] = fmt(scale, ownerItems);
          doc.evalSummary[itemsKey] = clone(ownerItems).map(({ locked: _l, ...rest }) => rest);
        } else {
          doc.evalSummary[itemsKey] = clone(ownerItems);
          doc.evalSummary[scale] = fmt(scale, ownerItems);
        }
        const target = scope === 'pair' ? { kind: 'pair' as const, pairKey: pairKey(RASH, DRUG_B) } : { kind: 'case' as const };
        const beforePres = resolveChecklistPresentation(doc, scale, target);
        expect(beforePres.items[1]).toMatchObject({ score: expectedScore, note: lockedNote, locked: true });
        expect(beforePres.items[1].unanswered).toBeFalsy();

        const edited = applyEvalSummaryPatchWithStatus(doc, {}, {
          caseId: doc.id, target, action: { kind: 'note', scale, slot: 1, note: '첫째 메모만 바꿈' },
        });
        expect(edited.status).toBe('applied');
        const ownerAfter = scope === 'pair' ? pairByDrug(edited.next, DRUG_B)[itemsKey]! : edited.next.evalSummary[itemsKey]!;
        expect(ownerAfter[1]).toMatchObject({ label: `Q${labels[1]}`, score: expectedScore, state: 'ok', note: lockedNote, locked: true });
        expect(ownerAfter[1].unanswered).toBeFalsy();

        const [reopened] = parseSavedCases([JSON.stringify(edited.next)], DEFAULT_REPORT_CONFIG);
        const recalc = await applyCaseCausalityFromFacts(reopened, 'clinical', DEFAULT_REPORT_CONFIG);
        const ownerFinal = scope === 'pair' ? pairByDrug(recalc, DRUG_B)[itemsKey]! : recalc.evalSummary[itemsKey]!;
        const finalSlot2 = ownerFinal.find((i) => i.note === lockedNote);
        expect(finalSlot2).toMatchObject({ score: expectedScore, state: 'ok', note: lockedNote, locked: true });
        expect(finalSlot2?.unanswered).toBeFalsy();
      }
    },
  );

  test('매칭 불가·중복 슬롯·역순 배열에서도 1번 메모 편집이 무관한 잠금과 원답을 유실시키지 않는다', () => {
    const doc = makeCase([DRUG_B]);
    const b = pairByDrug(doc, DRUG_B);
    const base = makeItems(KOR_CHECKLIST_LABELS, [3, 3], DRUG_B);
    const customLocked: CausalityChecklistItem = { label: '별도 메모 항목', state: 'ok', score: 1, note: '유지할 비표준', locked: true };
    const dupUnlocked: CausalityChecklistItem = { label: '2. 감량 또는 중단', state: 'na', score: 0, note: '구형 미잠금' };
    const dupLocked: CausalityChecklistItem = { label: 'Q2. 감량 또는 중단', state: 'ok', score: 3, note: '잠긴 2번', locked: true };
    const weirdOrder: CausalityChecklistItem[] = [...base.slice(2).reverse(), customLocked, dupUnlocked, dupLocked, base[0]];
    b.korItems = weirdOrder;
    const target = { kind: 'pair' as const, pairKey: pairKey(RASH, DRUG_B) };

    const res = applyEvalSummaryPatchWithStatus(doc, {}, {
      caseId: doc.id, target, action: { kind: 'note', scale: 'kor', slot: 1, note: '1번 수정' },
    });
    expect(res.status).toBe('applied');
    const after = pairByDrug(res.next, DRUG_B).korItems!;
    expect(after).toHaveLength(weirdOrder.length);
    expect(after.find((i) => i.label === '별도 메모 항목')).toEqual(customLocked);
    expect(after.find((i) => i.note === '잠긴 2번')).toEqual(dupLocked);
    expect(after.find((i) => i.note === '구형 미잠금')).toEqual(dupUnlocked);
    expect(after.find((i) => i.label === KOR_CHECKLIST_LABELS[0])).toMatchObject({ note: '1번 수정', locked: true });
    // 표시/총점 계산에서도 잠긴 2번이 우선됨
    expect(resolveChecklistPresentation(res.next, 'kor', target).items[1]).toMatchObject({ note: '잠긴 2번', score: 3, locked: true });
  });

  test('한 약의 두 증상·같은 증상의 두 약 격리, 메모→배지→복원, 무관한 본문 변경 불변', async () => {
    const base = makeCase([DRUG_A, DRUG_B]);
    const twoSymptoms: AdrCase = {
      ...base,
      adrRows: [
        { term: '발진', meddra: '', startDate: '2026-08-04', endDate: '', timeNote: '', outcome: '알 수 없음', sae: '비중대', action: '' },
        { term: '구토', meddra: '', startDate: '2026-08-05', endDate: '', timeNote: '', outcome: '알 수 없음', sae: '비중대', action: '' },
      ],
      evalSummary: {
        ...base.evalSummary,
        pairEvals: [
          ...base.evalSummary.pairEvals!,
          {
            ...clone(pairByDrug(base, DRUG_A)),
            id: 'synth_ep_a_vomit',
            term: '구토',
            korItems: makeItems(KOR_CHECKLIST_LABELS, [3, 0, 1], `${DRUG_A}_구토`),
            aiKorItems: makeItems(KOR_CHECKLIST_LABELS, [3, 0, 1], `${DRUG_A}_구토`),
          },
        ],
      },
    };
    const keyARash = pairKey('발진', DRUG_A);
    const keyAVomit = pairKey('구토', DRUG_A);
    const keyBRash = pairKey('발진', DRUG_B);
    const snapAVomit = clone(twoSymptoms.evalSummary.pairEvals!.find((p) => p.id === 'synth_ep_a_vomit')!);
    const snapBRash = clone(twoSymptoms.evalSummary.pairEvals!.find((p) => pairKey(p.term, p.drug) === keyBRash)!);

    // A-발진: 메모 -> 배지 -> 복원
    let cur = applyEvalSummaryPatchWithStatus(twoSymptoms, {}, {
      caseId: twoSymptoms.id,
      target: { kind: 'pair', pairKey: keyARash },
      action: { kind: 'note', scale: 'kor', slot: 1, note: 'A발진 메모' },
    }).next;
    cur = applyEvalSummaryPatchWithStatus(cur, {}, {
      caseId: cur.id,
      target: { kind: 'pair', pairKey: keyARash },
      action: { kind: 'badge', scale: 'kor', slot: 2, state: 'no', score: -2 },
    }).next;
    expect(cur.evalSummary.pairEvals!.find((p) => p.id === 'synth_ep_a_vomit')).toEqual(snapAVomit);
    expect(cur.evalSummary.pairEvals!.find((p) => pairKey(p.term, p.drug) === keyBRash)).toEqual(snapBRash);

    // 무관한 본문 변경 후 재계산해도 A-발진 편집/잠금 및 다른 쌍 보존
    const alteredDetail = await applyCaseCausalityFromFacts(
      { ...cur, detail: `${cur.detail} 무관한 안내 문구 추가.` },
      'clinical',
      DEFAULT_REPORT_CONFIG,
    );
    const aRashAfter = alteredDetail.evalSummary.pairEvals!.find((p) => pairKey(p.term, p.drug) === keyARash)!;
    expect(aRashAfter.korItems?.[0]).toMatchObject({ note: 'A발진 메모', locked: true });
    expect(aRashAfter.korItems?.[1]).toMatchObject({ score: -2, state: 'no', locked: true });
    const itemProjection = (items?: CausalityChecklistItem[]) =>
      items?.map(({ label, state, score, note, locked, unanswered }) => ({ label, state, score, note, locked: Boolean(locked), unanswered: Boolean(unanswered) }));
    expect(itemProjection(alteredDetail.evalSummary.pairEvals!.find((p) => pairKey(p.term, p.drug) === keyAVomit)?.korItems)).toEqual(itemProjection(snapAVomit.korItems));
    expect(itemProjection(alteredDetail.evalSummary.pairEvals!.find((p) => pairKey(p.term, p.drug) === keyBRash)?.korItems)).toEqual(itemProjection(snapBRash.korItems));

    // 복원 -> 재복원 (2회차 무변화)
    const r1 = applyEvalSummaryPatchWithStatus(alteredDetail, {}, {
      caseId: alteredDetail.id,
      target: { kind: 'pair', pairKey: keyARash },
      action: { kind: 'reset', scale: 'kor' },
    });
    expect(r1.status).toBe('applied');
    const r2 = applyEvalSummaryPatchWithStatus(r1.next, {}, {
      caseId: r1.next.id,
      target: { kind: 'pair', pairKey: keyARash },
      action: { kind: 'reset', scale: 'kor' },
    });
    expect(r2.status).toBe('unchanged');
  });
});
