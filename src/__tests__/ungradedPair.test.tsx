import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { PairEvalListItem } from '../components/PairEvalListItem';
import { createBlankCase, DEFAULT_REPORT_CONFIG } from '../data/seedCases';
import { parseAdrUpdateResponse } from '../domain/adrUpdate';
import * as tauriClinical from '../services/tauri/clinical';
import type { AdrCase } from '../types/adr';
import { ALL_EVAL_TOOLS } from '../utils/evalToolSelection';
import { applyCaseCausalityFromFacts, type ApplyCaseCausalityOptions } from '../workspace/caseCausality';
import { buildKaersReportText } from '../workspace/kaersReportText';
import { applyReviewResponse, formatReviewOutcomeSummary } from '../workspace/reviewResult';
import { applyEvalSummaryPatch, choosePairWho, resolveChecklistPresentation } from '../workspace/whoChoice';
import { parseSavedCases } from '../workspace/workspaceBootstrap';

beforeEach(() => {
  vi.spyOn(tauriClinical, 'evaluateCausalitySafe').mockResolvedValue(null);
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const DRUG = 'pregabalin 150mg';
const TERM = '어지러움';

function tableCase(): AdrCase {
  return {
    ...createBlankCase(),
    id: 'synthetic_ungraded',
    isBlank: false,
    detail: '2026-11-01 pregabalin 150mg 투여 시작. 2026-11-03 어지러움 발생 후 중단하여 회복됨.',
    suspectRows: [{
      drug: DRUG, kpicQuery: DRUG, dose: '1', doseNote: '150mg', freq: '2', interval: '1',
      startDate: '2026-11-01', endDate: '2026-11-03', indication: '신경병증 통증', meddraCode: '',
      action: '투여중지', rechallenge: '', lot: '',
    }],
    adrRows: [{
      term: TERM, meddra: '', startDate: '2026-11-03', endDate: '2026-11-05',
      timeNote: '', outcome: '회복됨', sae: '비중대', action: '투여중지',
    }],
  };
}

const recalculate = (c: AdrCase, opts?: ApplyCaseCausalityOptions) =>
  applyCaseCausalityFromFacts(c, 'clinical', DEFAULT_REPORT_CONFIG, undefined, opts);

async function review(causality: Record<string, unknown>, start = tableCase()) {
  const parsed = parseAdrUpdateResponse(`\`\`\`adr-update\n${JSON.stringify({ causality })}\n\`\`\``);
  if (!parsed.ok) throw new Error('parse');
  const applied = applyReviewResponse(start, parsed);
  return recalculate(applied.working, {
    recomputePairs: !applied.hasNewAiPairs, newAiReview: true, aiCaseWho: applied.aiCaseWho,
  });
}

const outcome = (finalCase: AdrCase, changedCount: number) => formatReviewOutcomeSummary({
  finalCase, reportConfig: DEFAULT_REPORT_CONFIG, changedCount, failedTargets: [],
  skipLiterature: false, guardrailWarnings: new Set(), truncationNotice: null,
});
const grades = (c: AdrCase) => (c.evalSummary.pairEvals ?? []).map((pair) => [pair.drug, pair.who]);
const kaers = (c: AdrCase) => buildKaersReportText(c).allText;

describe('AI 리뷰에서 아무도 매기지 않은 등급', () => {
  test('AI가 이름을 다르게 적으면 이름을 추측해 합치지 않고 표의 쌍은 미평가로 둔다', async () => {
    const c = await review({ pairs: [{ drug: `${DRUG} bid`, term: TERM, who: 'Probable' }] });
    expect(grades(c)).toEqual([[DRUG, '미평가'], [`${DRUG} bid`, 'Probable']]);
    const pair = c.evalSummary.pairEvals![0];
    expect([pair.kor, pair.naranjo, pair.korItems, pair.naranjoItems]).toEqual(['미평가', '미평가', undefined, undefined]);
    expect(pair.ruleWho).toBe('Possible (가능함)');
    expect(c.evalSummary.who).toBe('Probable');
  });

  test('보고서 전체에만 적은 등급은 대표에 남고 쌍에는 붙이지 않으며 다시 계산해도 유지된다', async () => {
    const c = await review({ who: 'Probable (상당히 확실함)' });
    expect(grades(c)).toEqual([[DRUG, '미평가']]);
    expect(c.evalSummary.who).toBe('Probable (상당히 확실함)');
    expect([c.evalSummary.kor, c.evalSummary.naranjo]).toEqual(['미평가', '미평가']);

    const again = await recalculate(c);
    expect(again.evalSummary.who).toBe('Probable (상당히 확실함)');
    expect(grades(again)).toEqual([[DRUG, '미평가']]);
  });

  test('AI 답에서 등급을 읽지 못하면 대표와 쌍 모두 미평가다', async () => {
    const c = await review({ pairs: [{ drug: DRUG, term: TERM }] });
    expect(grades(c)).toEqual([[DRUG, '미평가']]);
    expect([c.evalSummary.who, c.evalSummary.kor, c.evalSummary.naranjo]).toEqual(['미평가', '미평가', '미평가']);
    expect(c.opinion).not.toContain('미평가');
  });

  test('등급 없이 AI가 매긴 척도는 대표에서도 지우지 않는다', async () => {
    const c = await review({ pairs: [{ drug: DRUG, term: TERM, naranjo: '5점 (Probable)' }] });
    expect(c.evalSummary.pairEvals![0].who).toBe('미평가');
    expect(c.evalSummary.naranjo).toBe('5점 (Probable)');
    expect(c.evalSummary.kor).toBe('미평가');
  });

  test('리뷰 뒤 약이나 반응 이름을 고쳐 다시 계산한 새 쌍에 계산값을 채우지 않는다', async () => {
    const c = await review({ pairs: [{ drug: DRUG, term: TERM, who: 'Probable' }] });
    const renamedTerm = await recalculate({ ...c, adrRows: [{ ...c.adrRows[0], term: '졸림' }] });
    expect(grades(renamedTerm)).toEqual([[DRUG, '미평가']]);
    expect(renamedTerm.evalSummary.who).toBe('미평가');

    const renamedDrug = await recalculate({ ...c, suspectRows: [{ ...c.suspectRows[0], drug: 'gabapentin 100mg' }] });
    expect(renamedDrug.evalSummary.pairEvals!.map((pair) => pair.who)).toEqual(['미평가']);
    expect(renamedDrug.evalSummary.who).toBe('미평가');
  });

  test('AI 리뷰 없이 규칙으로 평가하는 경로와 예전 문서는 그대로다', async () => {
    const legacy = await recalculate(tableCase());
    expect(legacy.evalSummary.aiReview).toBeUndefined();
    expect(grades(legacy)).toEqual([[DRUG, 'Possible (가능함)']]);
    expect(legacy.evalSummary.who).toBe('Possible (가능함)');
    expect(legacy.evalSummary.naranjo).not.toBe('미평가');

    const reviewed = await review({ who: 'Probable' });
    const failedReview = await recalculate(reviewed, { recomputePairs: true });
    expect(failedReview.evalSummary.aiReview).toBeUndefined();
    expect(grades(failedReview)).toEqual([[DRUG, 'Possible (가능함)']]);
    expect(failedReview.evalSummary.who).toBe('Possible (가능함)');
  });

  test('평가자가 고른 등급은 지키고, 선택을 풀면 계산값이 아니라 AI의 전체 등급으로 돌아간다', async () => {
    const c = await review({ who: 'Probable' });
    const chosen = choosePairWho(c, c.evalSummary.pairEvals![0].id, 'Unlikely (가능성 적음)');
    const kept = await recalculate(chosen);
    expect(grades(kept)).toEqual([[DRUG, 'Unlikely (가능성 적음)']]);
    expect(kept.evalSummary.who).toBe('Unlikely (가능성 적음)');
    expect(kept.evalSummary.naranjo).toBe('미평가');

    const released = choosePairWho(kept, kept.evalSummary.pairEvals![0].id, null);
    expect(grades(released)).toEqual([[DRUG, '미평가']]);
    expect(released.evalSummary.who).toBe('Probable');
  });

  test('평가자가 잠근 문항은 보이고 계산 문항은 섞지 않는다', async () => {
    const c = await review({ pairs: [{ drug: DRUG, term: TERM }] });
    const edited = applyEvalSummaryPatch(c, {}, { action: { kind: 'badge', scale: 'naranjo', slot: 1, state: 'ok', score: 1 } });
    const again = await recalculate(edited);
    const pair = again.evalSummary.pairEvals![0];
    expect(pair.naranjoItems).toHaveLength(1);
    expect(pair.naranjoItems![0]).toMatchObject({ locked: true, score: 1 });
    expect(again.evalSummary.naranjoItems).toHaveLength(1);
    expect(again.evalSummary.who).toBe('미평가');
  });

  test('저장 후 다시 열고 재계산해도 표시와 전체 등급이 남는다', async () => {
    const c = await review({ who: 'Probable' });
    const [reopened] = parseSavedCases([JSON.stringify(c)], DEFAULT_REPORT_CONFIG);
    expect(reopened.evalSummary.aiReview?.who).toBe('Probable');
    const again = await recalculate(reopened);
    expect(again.evalSummary.who).toBe('Probable');
    expect(grades(again)).toEqual([[DRUG, '미평가']]);
  });

  test('KAERS 복사 글과 완료 안내는 등급 미확인으로 적는다', async () => {
    const c = await review({ pairs: [{ drug: DRUG, term: TERM }] });
    const text = kaers(c);
    const pairLine = text.split('\n').find((line) => line.startsWith(`- ${DRUG} — ${TERM}`))!;
    expect(pairLine).toMatch(/^- pregabalin 150mg — 어지러움: 등급 미확인( \/ CTCAE .+)?$/);
    expect(text).toContain('WHO-UMC: 등급 미확인');
    expect(text).not.toContain('미평가 /');
    const { summary, toastMessage, reviewSummary } = outcome(c, 1);
    expect(summary).toMatch(/^리뷰 완료: 등급 미확인(, CTCAE .+)? \(총 1개 항목 반영\)$/);
    expect(toastMessage).toBe(summary);
    expect(reviewSummary).toContain(`${DRUG} — ${TERM}: WHO-UMC 등급 미확인`);
    expect(outcome(c, 0).summary).toBe('리뷰 완료: 등급 미확인 (변경 사항 없음)');

    const rule = await recalculate(tableCase());
    expect(kaers(rule)).not.toContain('등급 미확인');
  });

  test('쌍 칩은 AI 리뷰 사례에서만 등급 미확인이라고 보인다', async () => {
    const c = await review({ pairs: [{ drug: DRUG, term: TERM }] });
    const item = (aiReview?: { who?: string }) => (
      <PairEvalListItem pe={c.evalSummary.pairEvals![0]} origIdx={0} isOpen={false} tools={ALL_EVAL_TOOLS} onToggle={() => {}} aiReview={aiReview} />
    );
    const { rerender } = render(item(c.evalSummary.aiReview));
    expect(screen.getByText('등급 미확인')).toBeTruthy();
    expect(screen.getByText('Naranjo 등급 미확인')).toBeTruthy();
    expect(screen.queryByText(/Possible/)).toBeNull();
    rerender(item(undefined));
    expect(screen.getByText('미평가')).toBeTruthy();
  });

  test('비어 있는 쌍은 펼친 화면에서 평가자가 규칙 계산을 골라 채우고 되돌릴 수 있다', async () => {
    const c = await review({ pairs: [{ drug: `${DRUG} bid`, term: TERM, who: 'Probable' }] });
    const onSelectWho = vi.fn();
    render(<PairEvalListItem pe={c.evalSummary.pairEvals![0]} origIdx={0} isOpen tools={ALL_EVAL_TOOLS} onToggle={() => {}} onSelectWho={onSelectWho} aiReview={c.evalSummary.aiReview} />);
    const option = screen.getByRole('button', { name: /규칙 계산/ });
    expect(option.getAttribute('aria-pressed')).toBe('false');
    expect(screen.queryByRole('button', { name: /AI 판단/ })).toBeNull();
    fireEvent.click(option);
    const [pairId, who] = onSelectWho.mock.calls[0];
    const chosen = await recalculate(choosePairWho(c, pairId, who));
    expect(grades(chosen)[0]).toEqual([DRUG, 'Possible (가능함)']);
    expect(chosen.evalSummary.pairEvals![0].whoLocked).toBe(true);
    expect(grades(choosePairWho(chosen, pairId, null))[0]).toEqual([DRUG, '미평가']);
  });

  test('전체 등급은 리뷰 당시의 약·이상반응에만 쓰고, 구성이 바뀌면 이어 쓰지 않는다', async () => {
    const c = await review({ who: 'Probable' });
    const changed = await recalculate({
      ...c,
      adrRows: [{ ...c.adrRows[0], term: '발진' }],
      suspectRows: [{ ...c.suspectRows[0], drug: 'gabapentin 100mg' }],
    });
    expect(changed.evalSummary.who).toBe('미평가');
    expect(kaers(changed)).not.toContain('Probable');
    expect(changed.evalSummary.aiReview).toEqual({});

    const emptied = await recalculate({ ...c, adrRows: [], suspectRows: [] });
    expect(emptied.evalSummary.who).toBe('미평가');
  });

  test('사례 문항을 잠근 뒤 AI가 WHO만 적어도 예전 계산 문항이 대표 점수에 남지 않는다', async () => {
    const rule = await recalculate(tableCase());
    const locked = applyEvalSummaryPatch(rule, {}, {
      target: { kind: 'case' }, action: { kind: 'badge', scale: 'kor', slot: 1, state: 'ok', score: 3 },
    });
    expect(locked.evalSummary.korItems!.length).toBe(8);
    const c = await review({ pairs: [{ drug: DRUG, term: TERM, who: 'Probable' }] }, locked);
    expect(c.evalSummary.pairEvals![0].kor).toBe('미평가');
    expect(c.evalSummary.korItems!.filter((item) => !item.locked && !item.unanswered)).toEqual([]);
    expect(c.evalSummary.korItems!.filter((item) => item.locked)).toHaveLength(1);
    const again = await recalculate(c);
    expect(again.evalSummary.kor).toBe(c.evalSummary.kor);
    expect(c.evalSummary.kor).toBe('미완성 (1/8문항)');

    const korItems = [3, 3, 1, 2, 1, 3, 0, 0].map((score, i) => ({ label: `${i + 1}.`, state: score ? 'ok' : 'na', score, note: 'AI 근거' }));
    const withItems = await review({ pairs: [{ drug: DRUG, term: TERM, who: 'Probable', korItems }] }, locked);
    expect(withItems.evalSummary.korItems!.filter((item) => item.note === 'AI 근거').length).toBeGreaterThanOrEqual(7);
  });

  test('평가 창은 아무도 매기지 않은 문항을 계산값 대신 미응답으로 보여 준다', async () => {
    const c = await review({ pairs: [{ drug: DRUG, term: TERM, who: 'Probable' }] });
    for (const target of [undefined, { kind: 'case' } as const]) {
      const { items } = resolveChecklistPresentation(c, 'naranjo', target);
      expect(items).toHaveLength(10);
      expect(items.every((item) => item.unanswered)).toBe(true);
    }
    const edited = applyEvalSummaryPatch(c, {}, {
      target: { kind: 'case' }, action: { kind: 'badge', scale: 'naranjo', slot: 1, state: 'ok', score: 1 },
    });
    expect(edited.evalSummary.naranjoItems!.filter((item) => !item.unanswered)).toHaveLength(1);

    const rule = resolveChecklistPresentation({ ...tableCase() }, 'naranjo');
    expect(rule.items.some((item) => !item.unanswered)).toBe(true);
  });

  test('표시가 없는 예전 문서에서는 척도만 있는 표 밖 쌍이 대표가 되지 않는다', async () => {
    const start = { ...tableCase(), suspectRows: [] };
    const reviewed = await review({ pairs: [{ drug: DRUG, term: TERM, naranjo: '5점 (Probable)' }] }, start);
    const { aiReview: _mark, ...legacySummary } = reviewed.evalSummary;
    const legacy = await recalculate({ ...reviewed, evalSummary: legacySummary });
    expect(legacy.evalSummary.who).not.toBe('미평가');
  });
});
