import { describe, expect, test } from 'vitest';
import { createBlankCase } from '../data/seedCases';
import {
  conflictTargetSignature,
  matchPairForSentence,
  reconcileOpinionCausality,
} from '../domain/evalChecklistOpinion';
import { verifyOpinionSyncResult } from '../domain/opinionSyncVerify';
import type { PairEval } from '../types/adr';
import { applyReviewCausalityGuardrails } from '../workspace/ai/reviewCausalityGuard';

const TERM = '발진';
const SKY = '합성정 하늘 8mg (성분가)';
const SKY_B = '합성정 하늘 8mg (성분나)';
const SEA = '가상약 바다 8mg';
const PROBABLE = 'Probable (상당히 확실함)';
const UNLIKELY = 'Unlikely (가능성 적음)';

function makePair(drug: string, who: string, id: string, extra?: Partial<PairEval>): PairEval {
  return {
    id,
    drug,
    term: TERM,
    who,
    aiWho: who,
    kor: '미평가',
    naranjo: '미평가',
    ctcae: '미평가',
    sae: '비중대',
    outcome: '',
    source: 'ai',
    ...extra,
  };
}

describe('결함 2: WHO 설명 괄호·무관한 괄호와 약물 귀속 범위 분리', () => {
  test.each([
    { label: 'Probable 영문 단독', tail: 'Probable로 판단한다', expectedDrug: SKY, expectConflict: false },
    { label: 'Probable 한글 병기', tail: 'Probable (상당히 확실함)로 판단한다', expectedDrug: SKY, expectConflict: false },
    { label: 'Unlikely 영문 단독', tail: 'Unlikely로 판단한다', expectedDrug: SKY, expectConflict: true },
    { label: 'Unlikely 한글 병기', tail: 'Unlikely (가능성 적음)로 판단한다', expectedDrug: SKY, expectConflict: true },
    { label: '무관한 검토일 괄호', tail: 'Probable로 판단한다 (검토일 2월 1일)', expectedDrug: SKY, expectConflict: false },
  ])('$label: 하늘에만 정확히 귀속되고 바다는 오경고 0건이다', ({ tail, expectedDrug, expectConflict }) => {
    const pairs = [makePair(SKY, PROBABLE, 'p0'), makePair(SEA, UNLIKELY, 'p1')];
    const text = `${SKY}의 ${TERM}은 WHO-UMC ${tail}.`;
    expect(matchPairForSentence(text, pairs)?.drug).toBe(expectedDrug);

    const evalSummary = { ...createBlankCase().evalSummary, who: PROBABLE, pairEvals: pairs };
    const guardWarnings = new Set<string>();
    const guard = applyReviewCausalityGuardrails(
      { ...createBlankCase(), evalSummary, opinion: text },
      pairs,
      guardWarnings,
    );
    expect(guard.conflicts.filter((c) => c.drug === SEA)).toHaveLength(0);
    if (expectConflict) {
      expect(guard.conflicts.filter((c) => c.drug === SKY && c.field === 'who')).toHaveLength(1);
    } else {
      expect(guard.conflicts).toHaveLength(0);
      expect(guard.working.opinion).toBe(text);
    }
  });

  test('명시한 성분이 후보에 없거나 약이 충돌하면 증상만 같은 다른 약으로 넘기지 않는다', () => {
    const skyBAndSea = [makePair(SKY_B, PROBABLE, 'p0'), makePair(SEA, UNLIKELY, 'p1')];
    expect(matchPairForSentence(`${SKY}의 ${TERM}은 WHO-UMC Probable (상당히 확실함)로 판단한다.`, skyBAndSea)).toBeNull();

    // 바다 함량 변경·생략 대조
    for (const seaVariant of ['가상약 바다 5mg', '가상약 바다']) {
      const pairs = [makePair(SKY, PROBABLE, 'p0'), makePair(seaVariant, UNLIKELY, 'p1')];
      const text = `${SKY}의 ${TERM}은 WHO-UMC Probable (상당히 확실함)로 판단한다.`;
      expect(matchPairForSentence(text, pairs)?.drug).toBe(SKY);
      const res = reconcileOpinionCausality(text, { ...createBlankCase().evalSummary, who: PROBABLE, pairEvals: pairs });
      expect(res.conflicts).toHaveLength(0);
    }

    // 성분가·성분나 동시 존재
    const bothIngredients = [makePair(SKY, PROBABLE, 'p0'), makePair(SKY_B, UNLIKELY, 'p1')];
    expect(matchPairForSentence(`${SKY}의 ${TERM}은 WHO-UMC Probable (상당히 확실함)로 판단한다.`, bothIngredients)?.drug).toBe(SKY);
    expect(matchPairForSentence(`${SKY_B}의 ${TERM}은 WHO-UMC Unlikely (가능성 적음)로 판단한다.`, bothIngredients)?.drug).toBe(SKY_B);

    // 약 순서 교환 및 역할(등급) 교환
    const reversedPairs = [makePair(SEA, PROBABLE, 'p1'), makePair(SKY, UNLIKELY, 'p0')];
    const textSwapped = `${SKY}의 ${TERM}은 WHO-UMC Probable (상당히 확실함)로 판단한다.`;
    const swappedRes = reconcileOpinionCausality(textSwapped, { ...createBlankCase().evalSummary, who: PROBABLE, pairEvals: reversedPairs });
    expect(swappedRes.conflicts.map((c) => c.drug)).toEqual([SKY]);

    // 약명이 실제로 생략된 기존 정상 문장 보존
    const omittedDrugPairs = [
      { drug: '합성약 A 10mg', term: '발진', who: PROBABLE },
      { drug: '합성약 B 20mg', term: '구토', who: UNLIKELY },
    ];
    expect(matchPairForSentence('발진은 WHO-UMC Probable로 판단한다.', omittedDrugPairs)?.drug).toBe('합성약 A 10mg');
  });

  test('허용된 동기화 적용 시 다른 약의 문장과 다른 척도(한국형·Naranjo)는 그대로 보존된다', () => {
    const pairs = [
      makePair(SKY, PROBABLE, 'p0', { kor: '7점 (Probable)', naranjo: '6점 (Probable)' }),
      makePair(SEA, UNLIKELY, 'p1', { kor: '-1점 (Unlikely)', naranjo: '0점 (Doubtful)' }),
    ];
    const opinion = [
      `${SKY}의 ${TERM}은 WHO-UMC Unlikely (가능성 적음)로 판단한다.`,
      `${SEA}의 ${TERM}은 WHO-UMC Unlikely (가능성 적음)로 판단한다.`,
      `${SKY} 한국형 7점 (Probable), Naranjo 6점 (Probable).`,
    ].join('\n');
    const evalSummary = { ...createBlankCase().evalSummary, who: PROBABLE, pairEvals: pairs };
    const preview = reconcileOpinionCausality(opinion, evalSummary, { apply: false });
    expect(preview.conflicts).toHaveLength(1);
    expect(preview.conflicts[0].drug).toBe(SKY);
    expect(preview.conflicts[0].autoFixable).toBe(true);

    const allowed = new Set(preview.conflicts.filter((c) => c.autoFixable !== false).map(conflictTargetSignature));
    const applied = reconcileOpinionCausality(opinion, evalSummary, { apply: true, allowedTargetSignatures: allowed });
    const appliedConflicts = applied.conflicts.filter((c) => c.applied);
    expect(appliedConflicts).toHaveLength(1);
    const verified = verifyOpinionSyncResult({
      beforeOpinion: opinion,
      afterOpinion: applied.opinion,
      evalSummary,
      approvedConflicts: preview.conflicts.filter((c) => c.autoFixable !== false),
      appliedConflicts,
    });
    expect(verified.ok).toBe(true);

    const lines = applied.opinion.split('\n');
    expect(lines[0]).toBe(`${SKY}의 ${TERM}은 WHO-UMC Probable (상당히 확실함)로 판단한다.`);
    expect(lines[1]).toBe(`${SEA}의 ${TERM}은 WHO-UMC Unlikely (가능성 적음)로 판단한다.`);
    expect(lines[2]).toBe(`${SKY} 한국형 7점 (Probable), Naranjo 6점 (Probable).`);
  });
});
