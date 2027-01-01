import { describe, expect, test } from 'vitest';
import { findAiRepairableSelfContradiction } from '../domain/causalityScoring';
import { gradeRecheckSignals, type GradeRecheckInput } from '../domain/gradeRecheckSignals';
import type { CausalityChecklistItem } from '../types/adr';

const items = (scores: Record<number, number>, extra: Partial<CausalityChecklistItem> = {}): CausalityChecklistItem[] =>
  Object.entries(scores).map(([slot, score]) => ({ label: `${slot}. 문항`, state: 'na', score, note: '', ...extra }));

/** 어긋남이 없는 Probable. 중단 후 호전했고 표의 조치도 중단이다. */
const consistent: GradeRecheckInput = {
  grade: 'Probable (상당히 확실함)', korItems: items({ 2: 3, 4: 2, 5: 1 }), naranjoItems: items({ 3: 1 }), actions: ['투여중지'],
};
const run = (patch: Partial<GradeRecheckInput>) => gradeRecheckSignals({ ...consistent, ...patch });

describe('등급만 다시 묻는 신호', () => {
  test('어긋남이 없으면 신호가 없다', () => {
    expect(run({})).toEqual([]);
    expect(run({ actions: ['용량감소'] })).toEqual([]);
  });

  test('S1: 한국형 2번과 Naranjo 3번이 모두 0 이하', () => {
    expect(run({ korItems: items({ 2: 0 }), naranjoItems: items({ 3: 0 }) })).toEqual(['S1']);
    expect(run({ korItems: items({ 2: -2 }), naranjoItems: items({ 3: 0 }) })).toEqual(['S1']);
  });

  test.each([['용량변경없음'], [''], ['미상'], ['용량증가']])('S3: 조치가 %j인데 호전 점수가 있다', (action) => {
    expect(run({ actions: [action] })).toEqual(['S3']);
  });

  test('S3: 같은 약의 행 가운데 하나라도 중단이면 중단이고, 행을 특정하지 못하면 보지 않는다', () => {
    expect(run({ actions: ['용량변경없음', '투여중지'] })).toEqual([]);
    expect(run({ actions: undefined })).toEqual([]);
  });

  test.each([['중단'], ['중지'], ['투여 중단'], ['투약 중단'], ['약물 중단'], ['감량']])('S3: 동일 의미 조치 표기(%j)는 중단·감량으로 정규화되어 불필요한 재확인 신호가 나지 않는다', (action) => {
    expect(run({ actions: [action] })).toEqual([]);
  });

  test.each([['유지'], ['용량 유지'], ['변경 없음'], ['알 수 없음'], ['미확인 조치'], ['투여중지 안함']])('S3: 실제 유지·미확인·정규화 불가 조치(%j)는 중단·감량으로 간주하지 않는다', (action) => {
    expect(run({ actions: [action] })).toEqual(['S3']);
  });

  test('S3: 여러 행 중 일부만 중단 별칭이면 중단으로 본다', () => {
    expect(run({ actions: ['용량변경없음', '중단'] })).toEqual([]);
  });

  test('대조군: 투여중지 표기가 정상일 때 정당한 척도 차이(K2 +3, N3 0)는 WHO 재확인 신호를 내지 않는다', () => {
    expect(run({ actions: ['투여중지'], korItems: items({ 2: 3, 4: 2, 5: 1 }), naranjoItems: items({ 3: 0 }) })).toEqual([]);
  });

  test('S4 제거: 감량 단독(K2 +3, N3 0)이나 특이 길항제(K2 0, N3 +1) 차이는 모순 신호가 아니다', () => {
    expect(run({ korItems: items({ 2: 3 }), naranjoItems: items({ 3: 0 }) })).toEqual([]);
    expect(run({ korItems: items({ 2: 0 }), naranjoItems: items({ 3: 1 }) })).toEqual([]);
  });

  test('S3 정밀화: 비중단 조치라도 K2 <= 0 또는 누락·미응답이고 N3 +1(특이 길항제 가능)이면 S3를 오발하지 않고, K2 > 0이면 S3를 유지한다', () => {
    expect(run({ actions: ['용량변경없음'], korItems: items({ 2: 0 }), naranjoItems: items({ 3: 1 }) })).toEqual([]);
    expect(run({ actions: ['용량변경없음'], korItems: items({ 2: 3 }), naranjoItems: items({ 3: 0 }) })).toEqual(['S3']);
    expect(run({ actions: ['용량변경없음'], korItems: [], naranjoItems: items({ 3: 1 }) })).toEqual([]);
    expect(run({ actions: ['용량변경없음'], korItems: items({ 2: 0 }, { unanswered: true }), naranjoItems: items({ 3: 1 }) })).toEqual([]);
  });

  test('없는 문항과 점수를 적지 않은 문항은 0이 아니다', () => {
    expect(run({ naranjoItems: [] })).toEqual([]);
    expect(run({ korItems: items({ 2: 0 }), naranjoItems: undefined })).toEqual([]);
    expect(run({ korItems: items({ 2: 0 }, { unanswered: true }), naranjoItems: items({ 3: 0 }) })).toEqual([]);
  });

  test('대체 원인과 Certain 미확인', () => {
    expect(run({ korItems: items({ 2: 3, 4: -3 }) })).toEqual(['alt_cause']);
    expect(run({ korItems: items({ 2: 3, 5: -1 }) })).toEqual(['alt_cause']);
    expect(run({ grade: 'Certain', korItems: items({ 2: 3, 7: 0, 8: 0 }) })).toEqual(['certain_unconfirmed']);
    expect(run({ grade: 'Certain', korItems: items({ 2: 3, 7: 0, 8: 0 }), rechallengeRecurred: true })).toEqual([]);
  });

  test.each(['Possible', 'Unlikely', 'Conditional', 'Unassessable', '미평가', ''])('%j 등급은 묻지 않는다', (grade) => {
    expect(run({ grade, korItems: items({ 2: 0, 4: -3 }), naranjoItems: items({ 3: 0 }) })).toEqual([]);
  });

  test('평가자가 잠갔거나 답한 것은 묻지 않는다', () => {
    const bad = { korItems: items({ 2: 0 }), naranjoItems: items({ 3: 0 }) };
    expect(run({ ...bad, whoLocked: true })).toEqual([]);
    expect(run({ ...bad, lockedKorItems: items({ 2: 0 }, { locked: true }) })).toEqual([]);
    expect(run({ ...bad, lockedNaranjoItems: items({ 3: 0 }, { locked: true }) })).toEqual([]);
    expect(run({ ...bad, answered: { dechallenge: true } })).toEqual([]);
    expect(run({ korItems: items({ 2: 3, 4: -3 }), answered: { alternativeCause: true } })).toEqual([]);
    expect(run({ korItems: items({ 2: 3, 4: -3 }), lockedKorItems: items({ 4: -3 }, { locked: true }) })).toEqual([]);
    expect(run({ grade: 'Certain', korItems: items({ 2: 3, 7: 0, 8: 0 }), answered: { rechallenge: true } })).toEqual([]);
  });

  test('기존 V5 자동 수리가 걸리던 답은 모두 새 신호에도 걸린다', () => {
    const grades = ['Certain', 'Probable (상당히 확실함)', 'Possible', undefined];
    const values = [undefined, -3, -2, -1, 0, 1, 3];
    let fired = 0;
    for (const grade of grades) for (const k4 of values) for (const k5 of values) for (const k7 of values) for (const k8 of values) {
      const scores = Object.fromEntries([[4, k4], [5, k5], [7, k7], [8, k8]].filter(([, v]) => v !== undefined));
      const korItems = items(scores as Record<number, number>);
      for (const rechallengeRecurred of [true, false]) {
        const old = findAiRepairableSelfContradiction(grade, korItems, { rechallengeRecurred });
        if (!old) continue;
        fired += 1;
        expect(gradeRecheckSignals({ grade, korItems, rechallengeRecurred })).toContain(old.subtype);
      }
    }
    expect(fired).toBeGreaterThan(0);
  });
});

test('점수 없는 메모 잠금은 평가자가 확정한 점수와 구별한다', () => {
  const bad = { korItems: items({ 2: 3 }), actions: ['용량변경없음'] };
  expect(run(bad)).toContain('S3');
  expect(run({ ...bad, lockedKorItems: items({ 2: 0 }, { locked: true, unanswered: true }) })).toContain('S3');
});
