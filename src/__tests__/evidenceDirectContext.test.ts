import { describe, expect, test } from 'vitest';
import { createBlankCase } from '../data/seedCases';
import { reconcileOpinionCausality } from '../domain/evalChecklistOpinion';
import type { AdrCase } from '../types/adr';

const summary = (patch: Partial<AdrCase['evalSummary']> = {}): AdrCase['evalSummary'] => ({
  ...createBlankCase().evalSummary, who: 'Possible (가능함)', kor: '미평가', naranjo: '미평가', ...patch,
});

describe('인과성 등급 — 등급에 직접 붙은 참고·부정 표현만 제외한다', () => {
  test.each([
    '합성약 A의 발진은 대안 원인이 없어 Probable로 평가한다.',
    '합성약 A의 발진은 Probable로 평가되나 재투여 정보는 없어 판단이 어렵다.',
    '합성약 A의 발진은 Probable로 평가하는 것이 불가피하다.',
  ])('불일치를 충돌로 남긴다: %s', (opinion) => {
    expect(reconcileOpinionCausality(opinion, summary()).conflicts).toHaveLength(1);
  });

  test.each([
    '최종 Possible로 평가한다. 대안으로 Probable을 검토했다.',
    '합성약 A의 발진은 Possible로 평가하며 Probable로 보기 어렵다.',
  ])('참고이거나 부정된 등급은 결론으로 보지 않는다: %s', (opinion) => {
    expect(reconcileOpinionCausality(opinion, summary()).conflicts).toEqual([]);
  });

  test('[0.1.46 최종 범위 축소] 순수 등급 괄호는 동기화하고 비등급 괄호는 원문을 보존한다', () => {
    for (const label of ['Naranjo', 'Naranjo 척도', 'Naranjo 알고리즘']) {
      const synced = reconcileOpinionCausality(`${label} 6점 (Probable)`, summary({ naranjo: '4점 (Possible)' }), { apply: true });
      expect(synced.opinion, `pure ${label}`).toBe(`${label} 4점 (Possible)`);
      expect(synced.conflicts[0].applied, `pure ${label}`).toBe(true);

      for (const note of ['재투여 기록 없음', '타원 평가']) {
        const raw = `${label} 6점 (${note})`;
        const kept = reconcileOpinionCausality(raw, summary({ naranjo: '4점 (Possible)' }), { apply: true });
        expect(kept.opinion, `${label} (${note})`).toBe(raw);
        expect(kept.conflicts[0], `${label} (${note})`).toMatchObject({ applied: false, autoFixable: false });
      }
    }
  });
});
