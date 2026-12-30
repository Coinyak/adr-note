import { act, renderHook } from '@testing-library/react';
import { describe, expect, test } from 'vitest';
import { createBlankCase, DEFAULT_REPORT_CONFIG } from '../data/seedCases';
import {
  conflictTargetSignature,
  reconcileOpinionCausality,
} from '../domain/evalChecklistOpinion';
import { verifyOpinionSyncResult } from '../domain/opinionSyncVerify';
import {
  extractExplicitOpinionWhoKey,
  extractWhoMentions,
  findAutoReplaceableWhoMention,
} from '../domain/opinionGradeContext';
import { parseOpinionScaleMentions } from '../domain/opinionGradeParser';
import { KOR_ALLOWED_SCORES, NARANJO_ALLOWED_SCORES } from '../domain/scaleTotal';
import type { AdrCase } from '../types/adr';
import { useReviewVerification } from '../workspace/ai/useReviewVerification';
import { resolveDisplayedCausalityConflicts } from '../workspace/ai/reviewVerification';
import { parseSavedCases } from '../workspace/workspaceBootstrap';

const korGrade = (s: number) => (s >= 12 ? 'Certain' : s >= 6 ? 'Probable' : s >= 2 ? 'Possible' : 'Unlikely');
const narGrade = (s: number) => (s >= 9 ? 'Definite' : s >= 5 ? 'Probable' : s >= 1 ? 'Possible' : 'Doubtful');

const allPossibleSums = (allowed: Record<number, readonly number[]>): number[] => {
  let sums = new Set<number>([0]);
  for (const vals of Object.values(allowed)) {
    const next = new Set<number>();
    for (const s of sums) {
      for (const v of vals) next.add(s + v);
    }
    sums = next;
  }
  return [...sums].sort((a, b) => a - b);
};

const ALL_KOR_SUMS = allPossibleSums(KOR_ALLOWED_SCORES);
const ALL_NAR_SUMS = allPossibleSums(NARANJO_ALLOWED_SCORES);

const mkEval = (patch: Partial<AdrCase['evalSummary']> = {}): AdrCase['evalSummary'] => ({
  ...createBlankCase().evalSummary,
  who: 'Possible (가능함)',
  kor: '3점 (Possible)',
  naranjo: '4점 (Possible)',
  pairEvals: [],
  ...patch,
});

const mkCase = (opinion: string, evalPatch: Partial<AdrCase['evalSummary']> = {}): AdrCase => ({
  ...createBlankCase(),
  id: 'arch_test_case',
  isBlank: false,
  title: '아키텍처 검증 합성 사례',
  opinion,
  showOpinion: true,
  customOpinionEdited: false,
  evalSummary: mkEval(evalPatch),
});

describe('결함 A — 한국형 척도 버전과 점수 구조적 분리', () => {
  test('한국형 공식 허용 배점으로 가능한 모든 정수 총점에서 일치·불일치·근거 괄호 보존이 정확하다', () => {
    for (const score of ALL_KOR_SUMS) {
      const target = `${score}점 (${korGrade(score)})`;
      const opinion = `한국형 ${score}점으로 평가한다.`;
      const match = reconcileOpinionCausality(opinion, mkEval({ kor: target }), { apply: true });
      expect(match.opinion, `match ${score}`).toBe(opinion);
      expect(match.conflicts, `match conflicts ${score}`).toEqual([]);

      const withGradeParen = `한국형 ${score}점 (${korGrade(score)})으로 평가한다.`;
      const matchParen = reconcileOpinionCausality(withGradeParen, mkEval({ kor: target }), { apply: true });
      expect(matchParen.opinion, `paren match ${score}`).toBe(withGradeParen);
      expect(matchParen.conflicts, `paren conflicts ${score}`).toEqual([]);

      const other = score === 6 ? 3 : 6;
      const otherTarget = `${other}점 (${korGrade(other)})`;
      const fixed = reconcileOpinionCausality(withGradeParen, mkEval({ kor: otherTarget }), { apply: true });
      expect(fixed.opinion, `fix ${score}->${other}`).toBe(`한국형 ${other}점 (${korGrade(other)})으로 평가한다.`);
      expect(fixed.conflicts[0]).toMatchObject({ field: 'kor', applied: true, autoFixable: true });

      const withNoteParen = `한국형 ${score}점 (재투여 미상)으로 평가한다.`;
      const noteMatch = reconcileOpinionCausality(withNoteParen, mkEval({ kor: target }), { apply: true });
      expect(noteMatch.opinion, `note match ${score}`).toBe(withNoteParen);
      expect(noteMatch.conflicts, `note match conflicts ${score}`).toEqual([]);
      const noteFixed = reconcileOpinionCausality(withNoteParen, mkEval({ kor: otherTarget }), { apply: true });
      expect(noteFixed.opinion, `note keep ${score}->${other}`).toBe(withNoteParen);
      expect(noteFixed.conflicts[0]).toMatchObject({ field: 'kor', applied: false, autoFixable: false });
    }
  });

  test('반대 방향(10+d vs d)에서도 두 자리 점수를 한 자리로 오독하지 않는다', () => {
    for (let d = 0; d <= 9; d += 1) {
      const tenPlus = 10 + d;
      const opinion = `한국형 ${tenPlus}점으로 평가한다.`;
      const target = `${d}점 (${korGrade(d)})`;
      const detected = reconcileOpinionCausality(opinion, mkEval({ kor: target }), { apply: false });
      expect(detected.conflicts).toHaveLength(1);
      expect(detected.conflicts[0]).toMatchObject({ field: 'kor', found: `${tenPlus}점`, expected: target, autoFixable: true });
      const applied = reconcileOpinionCausality(opinion, mkEval({ kor: target }), { apply: true });
      expect(applied.opinion).toBe(`한국형 ${d}점 (${korGrade(d)})으로 평가한다.`);
    }
  });

  test('다양한 공식 한국형 버전 표기(v2, v2.0, 2.0, (v2.0), 2판)는 보존하고 점수만 최소 편집한다', () => {
    const labels = ['한국형', '한국형 v2', '한국형 v2.0', '한국형 2.0', '한국형 3.0', '한국형 (v2.0)', '한국형 2판', '한국형 체크리스트', '한국형 알고리즘'];
    for (const label of labels) {
      const opinion = `${label} 12점으로 평가한다.`;
      const parsed = parseOpinionScaleMentions(opinion).kor;
      expect(parsed, label).toHaveLength(1);
      expect(parsed[0].score, label).toBe('12');

      const fixed = reconcileOpinionCausality(opinion, mkEval({ kor: '6점 (Probable)' }), { apply: true });
      expect(fixed.opinion, label).toBe(`${label} 6점 (Probable)으로 평가한다.`);
    }
  });
});

describe('Naranjo 전수 점수 및 공식 범위 밖 점수 보호 (C4)', () => {
  test('Naranjo 공식 허용 배점으로 가능한 모든 정수 총점에서 일치·불일치·근거 괄호 보존이 정확하다', () => {
    for (const score of ALL_NAR_SUMS) {
      const target = `${score}점 (${narGrade(score)})`;
      const opinion = `Naranjo ${score}점으로 평가한다.`;
      const match = reconcileOpinionCausality(opinion, mkEval({ naranjo: target }), { apply: true });
      expect(match.opinion, `nar match ${score}`).toBe(opinion);
      expect(match.conflicts, `nar conflicts ${score}`).toEqual([]);

      const withGradeParen = `Naranjo ${score}점 (${narGrade(score)})으로 평가한다.`;
      const other = score === 4 ? 7 : 4;
      const otherTarget = `${other}점 (${narGrade(other)})`;
      const fixed = reconcileOpinionCausality(withGradeParen, mkEval({ naranjo: otherTarget }), { apply: true });
      expect(fixed.opinion, `nar fix ${score}->${other}`).toBe(`Naranjo ${other}점 (${narGrade(other)})으로 평가한다.`);
      expect(fixed.conflicts[0]).toMatchObject({ field: 'naranjo', applied: true, autoFixable: true });

      const withNoteParen = `Naranjo ${score}점 (대체원인 미상)으로 평가한다.`;
      const noteMatch = reconcileOpinionCausality(withNoteParen, mkEval({ naranjo: target }), { apply: true });
      expect(noteMatch.opinion, `nar note match ${score}`).toBe(withNoteParen);
      expect(noteMatch.conflicts, `nar note match conflicts ${score}`).toEqual([]);
      const noteKeep = reconcileOpinionCausality(withNoteParen, mkEval({ naranjo: otherTarget }), { apply: true });
      expect(noteKeep.opinion, `nar note keep ${score}->${other}`).toBe(withNoteParen);
      expect(noteKeep.conflicts[0]).toMatchObject({ field: 'naranjo', applied: false, autoFixable: false });
    }
  });

  test('항목 목록 없이 공식 범위를 벗어난 점수가 들어오면 자동 수정을 차단하고 확인 전용으로 남긴다', () => {
    const korOut = reconcileOpinionCausality('한국형 12점으로 평가한다.', mkEval({ kor: '25점 (Certain)' }), { apply: true });
    expect(korOut.opinion).toBe('한국형 12점으로 평가한다.');
    expect(korOut.conflicts[0]).toMatchObject({ field: 'kor', applied: false, autoFixable: false });

    const narOut = reconcileOpinionCausality('Naranjo 5점으로 평가한다.', mkEval({ naranjo: '20점 (Definite)' }), { apply: true });
    expect(narOut.opinion).toBe('Naranjo 5점으로 평가한다.');
    expect(narOut.conflicts[0]).toMatchObject({ field: 'naranjo', applied: false, autoFixable: false });
  });
});

describe('결함 B — WHO 한영 병기 원자적 단위 처리', () => {
  test('한글(영문), 영문(한글), 공백 차이 모두 양쪽을 원자적으로 함께 교체한다', () => {
    const cases: Array<[string, string]> = [
      ['WHO-UMC 상당히 확실함(Probable)으로 평가한다.', 'WHO-UMC 가능함(Possible)으로 평가한다.'],
      ['WHO-UMC 상당히 확실함 ( Probable )으로 평가한다.', 'WHO-UMC 가능함 ( Possible )으로 평가한다.'],
      ['WHO-UMC Probable (상당히 확실함)으로 평가한다.', 'WHO-UMC Possible (가능함)으로 평가한다.'],
      ['WHO-UMC Probable(상당히 확실함)으로 평가한다.', 'WHO-UMC Possible(가능함)으로 평가한다.'],
      ['WHO-UMC Probable로 평가한다.', 'WHO-UMC Possible로 평가한다.'],
      ['WHO-UMC 기준상 상당히 확실함으로 판단한다.', 'WHO-UMC 기준상 가능함으로 판단한다.'],
    ];
    for (const [before, after] of cases) {
      const res = reconcileOpinionCausality(before, mkEval({ who: 'Possible (가능함)' }), { apply: true });
      expect(res.opinion, before).toBe(after);
      expect(res.conflicts[0]).toMatchObject({ field: 'who', applied: true, autoFixable: true });
      // 동기화 직후 잔여 충돌이 없어야 한다.
      expect(reconcileOpinionCausality(res.opinion, mkEval({ who: 'Possible (가능함)' }), { apply: false }).conflicts, after).toEqual([]);
    }
    // 비등급 괄호가 결합된 WHO 표기는 원문을 보존하고 확인 전용으로 남긴다(0.1.46 최종 범위 축소).
    for (const noteOpinion of [
      'WHO-UMC Probable (재투여 기록 없음)으로 평가한다.',
      'WHO-UMC 상당히 확실함(Probable) (재투여 기록 없음)으로 평가한다.',
    ]) {
      const res = reconcileOpinionCausality(noteOpinion, mkEval({ who: 'Possible (가능함)' }), { apply: true });
      expect(res.opinion, noteOpinion).toBe(noteOpinion);
      expect(res.conflicts[0]).toMatchObject({ field: 'who', applied: false, autoFixable: false });
    }
  });

  test('기존부터 한영 병기가 불일치하는 경우(한글 선행 또는 영문 불일치)는 자동 수정하지 않고 확인 전용으로 남긴다', () => {
    for (const opinion of [
      'WHO-UMC 상당히 확실함(Possible)으로 평가한다.',
      'WHO-UMC 확실함(Possible)으로 평가한다.',
      'WHO-UMC Probable (가능함)으로 평가한다.',
      'WHO-UMC 상당히 확실함(Certain)으로 평가한다.',
    ]) {
      const res = reconcileOpinionCausality(opinion, mkEval({ who: 'Possible (가능함)' }), { apply: true });
      expect(res.opinion, opinion).toBe(opinion);
      expect(res.conflicts, opinion).toHaveLength(1);
      expect(res.conflicts[0]).toMatchObject({ field: 'who', applied: false, autoFixable: false });
      expect(findAutoReplaceableWhoMention(opinion), opinion).toBeNull();
    }
  });

  test('Conditional/Unclassified 및 Unassessable/Unclassifiable 표기를 올바르게 인식하고 동기화한다', () => {
    const cond = reconcileOpinionCausality(
      'WHO-UMC Conditional/Unclassified로 평가한다.',
      mkEval({ who: 'Possible (가능함)' }),
      { apply: true },
    );
    expect(cond.opinion).toBe('WHO-UMC Possible로 평가한다.');

    const unass = reconcileOpinionCausality(
      'WHO-UMC Unassessable/Unclassifiable로 평가한다.',
      mkEval({ who: 'Unassessable (평가불가)' }),
      { apply: true },
    );
    expect(unass.conflicts).toEqual([]);
  });
});

describe('결함 C·D — 과거 평가 귀속 및 쉼표가 있는 가정문 보호', () => {
  test.each([
    ['이전 평가 기록', '이전 평가에서 Naranjo 5점으로 기록했다.', { naranjo: '4점 (Possible)' }],
    ['이전 평가 평가했다', '이전 평가에서 Naranjo 5점으로 평가했다.', { naranjo: '4점 (Possible)' }],
    ['이전 평가 쉼표 포함', '이전 평가에서, Naranjo 5점으로 평가했다.', { naranjo: '4점 (Possible)' }],
    ['과거 평가 WHO', '과거 평가에서는 WHO-UMC Probable로 평가했다.', { who: 'Possible (가능함)' }],
    ['타원 소견서 한국형', '타원 소견서에는 한국형 6점으로 평가했다.', { kor: '3점 (Possible)' }],
    ['날짜 지정 평가', '2025-11-01 평가에서 Naranjo 5점으로 판단했다.', { naranjo: '4점 (Possible)' }],
    ['차수 지정 검토', '1차 검토에서 한국형 12점으로 분류되었다.', { kor: '6점 (Probable)' }],
    ['가정문 쉼표 없음', '만약 재투여가 양성이라면 Naranjo 5점으로 평가한다.', { naranjo: '4점 (Possible)' }],
    ['가정문 쉼표 있음(Nar)', '만약 재투여가 양성이라면, Naranjo 5점으로 평가한다.', { naranjo: '4점 (Possible)' }],
    ['가정문 쉼표 있음(WHO)', '만약 재투여가 양성이라면, WHO-UMC Probable로 평가한다.', { who: 'Possible (가능함)' }],
    ['가정문 쉼표 있음(Kor)', '재투여 반응이 있었다면, 한국형 6점으로 평가했을 것이다.', { kor: '3점 (Possible)' }],
    ['경우 가정문', '재투여가 양성일 경우, Naranjo 5점으로 평가한다.', { naranjo: '4점 (Possible)' }],
  ])('%s: 원문을 보호하고 확인 전용으로 남긴다', (_label, opinion, evalPatch) => {
    const res = reconcileOpinionCausality(opinion, mkEval(evalPatch), { apply: true });
    expect(res.opinion, opinion).toBe(opinion);
    expect(res.conflicts.length, opinion).toBeGreaterThanOrEqual(1);
    expect(res.conflicts.every((c) => !c.applied && c.autoFixable === false), opinion).toBe(true);
  });

  test('[0.1.46 PART A 변경] 과거 평가와 현재 평가가 같은 문장에 공존하면 원문을 보존하고 확인 전용으로 남긴다', () => {
    // 이전 기대 동작: 대비 접속사로 절을 나눠 현재 결론만 자동 치환.
    // 변경 이유: PART A 확정 범위상 과거·현재 혼재 문장은 직접 확인 대상으로 제한한다.
    const opinion = '과거 평가에서 Naranjo 7점으로 평가했으나 최종적으로 Naranjo 5점으로 평가했다.';
    const res = reconcileOpinionCausality(opinion, mkEval({ naranjo: '4점 (Possible)' }), { apply: true });
    expect(res.opinion).toBe(opinion);
    expect(res.conflicts).toHaveLength(1);
    expect(res.conflicts[0]).toMatchObject({ field: 'naranjo', applied: false, autoFixable: false });
  });

  test('extractExplicitOpinionWhoKey도 과거 평가 귀속과 인용문을 현재 WHO 결론으로 오독하지 않는다', () => {
    expect(extractExplicitOpinionWhoKey('이전 평가에서 WHO-UMC Certain으로 평가했다.')).toBeNull();
    expect(extractExplicitOpinionWhoKey('전원 문서에 "WHO-UMC Certain"으로 적혀 있다.')).toBeNull();
    expect(extractExplicitOpinionWhoKey('만약 재투여가 양성이라면, WHO-UMC Certain으로 평가한다.')).toBeNull();
    expect(extractExplicitOpinionWhoKey('WHO-UMC Certain으로 평가한다.')).toBe('Certain');
  });
});

describe('척도 독립성 (C2) 및 동일 문장 반복·다중 충돌 (C3)', () => {
  test('Naranjo 알고리즘 5점 (Probable)에서 Probable이 WHO로 새어 나오지 않는다', () => {
    const opinion = 'Naranjo 알고리즘 5점 (Probable)로 평가한다.';
    expect(extractWhoMentions(opinion)).toEqual([]);
    const res = reconcileOpinionCausality(opinion, mkEval({ who: 'Possible (가능함)', naranjo: '5점 (Probable)' }), { apply: true });
    expect(res.conflicts).toEqual([]);
    expect(res.opinion).toBe(opinion);
  });

  test('동일 문장이 두 번 반복돼도 첫 번째 서명만 허용하면 첫 번째 위치만 수정된다', () => {
    const sentence = '가상약 알파 발진은 WHO-UMC Probable로 평가한다.';
    const opinion = `${sentence} ${sentence}`;
    const evalSummary = mkEval({
      who: 'Possible (가능함)',
      pairEvals: [
        { id: 'p1', drug: '가상약 알파', term: '발진', who: 'Possible (가능함)', kor: '3점 (Possible)', naranjo: '4점 (Possible)', ctcae: 'G1', sae: '비중대', outcome: '' },
        { id: 'p2', drug: '가상약 베타', term: '두통', who: 'Probable (상당히 확실함)', kor: '6점 (Probable)', naranjo: '6점 (Probable)', ctcae: 'G1', sae: '비중대', outcome: '' },
      ],
    });
    const detected = reconcileOpinionCausality(opinion, evalSummary, { apply: false });
    expect(detected.conflicts).toHaveLength(2);
    expect(detected.conflicts[0].spanStart).not.toBe(detected.conflicts[1].spanStart);
    expect(conflictTargetSignature(detected.conflicts[0])).not.toBe(conflictTargetSignature(detected.conflicts[1]));

    const onlyFirst = new Set([conflictTargetSignature(detected.conflicts[0])]);
    const scoped = reconcileOpinionCausality(opinion, evalSummary, { apply: true, allowedTargetSignatures: onlyFirst });
    expect(scoped.opinion).toBe(`가상약 알파 발진은 WHO-UMC Possible로 평가한다. ${sentence}`);
    expect(scoped.conflicts.filter((c) => c.applied)).toHaveLength(1);
    expect(scoped.conflicts.filter((c) => !c.applied)).toHaveLength(1);

    // 같은 pairKey::field 복수 충돌이 resolveDisplayedCausalityConflicts에서 유실되지 않아야 한다.
    const reverted = resolveDisplayedCausalityConflicts(scoped.conflicts, mkCase(opinion, evalSummary));
    expect(reverted.filter((c) => !c.applied)).toHaveLength(2);
  });
});

describe('C5 수정 후 일관성 검증 및 변형 관계(Metamorphic) 속성', () => {
  test('verifyOpinionSyncResult는 편집 구간 밖 변경이 있으면 즉시 거부한다', () => {
    const before = 'WHO-UMC Probable로 평가한다.';
    const evalSummary = mkEval({ who: 'Possible (가능함)' });
    const detected = reconcileOpinionCausality(before, evalSummary, { apply: false });
    const tampered = 'WHO-UMC Possible로 변경됨.';
    const check = verifyOpinionSyncResult({
      beforeOpinion: before,
      afterOpinion: tampered,
      evalSummary,
      approvedConflicts: detected.conflicts,
      appliedConflicts: detected.conflicts.map((c) => ({ ...c, applied: true })),
    });
    expect(check.ok).toBe(false);
    expect(check.reason).toContain('원문이 변경');
  });

  test('변형 관계: 무관한 문장·날짜·수치 추가, 다른 척도 변경, 이중 실행 멱등성, 저장·Undo 왕복', () => {
    const baseOpinion = 'WHO-UMC 상당히 확실함(Probable)으로 평가한다. 한국형 12점 (Certain)으로 평가한다.';
    const baseEval = mkEval({ who: 'Possible (가능함)', kor: '6점 (Probable)', naranjo: '4점 (Possible)' });

    const r1 = reconcileOpinionCausality(baseOpinion, baseEval, { apply: true });
    expect(r1.opinion).toBe('WHO-UMC 가능함(Possible)으로 평가한다. 한국형 6점 (Probable)으로 평가한다.');

    // 이중 실행 멱등성
    const r2 = reconcileOpinionCausality(r1.opinion, baseEval, { apply: true });
    expect(r2.opinion).toBe(r1.opinion);
    expect(r2.conflicts).toEqual([]);

    // 무관한 임상 문장·날짜·검사 수치 추가
    const withNoise = `2026-12-01 ANC 1.2×10⁹/L, ALT 180 U/L, 용량 500mg 확인되었다. ${baseOpinion}`;
    const rNoise = reconcileOpinionCausality(withNoise, baseEval, { apply: true });
    expect(rNoise.opinion).toBe(`2026-12-01 ANC 1.2×10⁹/L, ALT 180 U/L, 용량 500mg 확인되었다. ${r1.opinion}`);

    // 무관한 Naranjo 변경이 WHO/한국형 판정을 바꾸지 않음
    const rOtherScale = reconcileOpinionCausality(baseOpinion, { ...baseEval, naranjo: '9점 (Definite)' }, { apply: true });
    expect(rOtherScale.opinion).toBe(r1.opinion);

    // 훅 경유 동기화 -> Undo -> 재동기화 -> 저장·재열기 왕복
    let state = mkCase(baseOpinion, baseEval);
    const undoStack: AdrCase[] = [];
    const toasts: string[] = [];
    const { result } = renderHook(() => useReviewVerification({
      getCaseById: (id) => (state.id === id ? state : undefined),
      updateCaseById: (id, updater, pushUndo = false) => {
        if (state.id !== id) return;
        const next = updater(state);
        if (next !== state) {
          if (pushUndo) undoStack.push(state);
          state = next;
        }
      },
      showToast: (msg) => toasts.push(msg),
    }));
    const initialDetected = reconcileOpinionCausality(state.opinion, state.evalSummary, { apply: false });
    act(() => {
      result.current.setReviewVerification({
        caseId: state.id,
        source: 'single',
        violations: [],
        questions: [],
        repullHits: [],
        blockedRowKeys: [],
        causalityConflicts: initialDetected.conflicts,
      });
    });
    act(() => { result.current.applyReviewCausalityFix(state.id); });
    expect(state.opinion).toBe(r1.opinion);
    expect(toasts[toasts.length - 1]).toContain('동기화했습니다');

    // 저장·재열기
    const reopened = parseSavedCases([JSON.stringify(state)], DEFAULT_REPORT_CONFIG);
    expect(reopened[0]?.opinion).toBe(r1.opinion);

    // Undo 후 재동기화
    state = undoStack.pop()!;
    expect(state.opinion).toBe(baseOpinion);
    act(() => { result.current.applyReviewCausalityFix(state.id); });
    expect(state.opinion).toBe(r1.opinion);
  });
});
