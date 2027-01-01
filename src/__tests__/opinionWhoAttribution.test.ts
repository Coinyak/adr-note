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

  test('띄움·붙임 24조건 전체에서 귀속·경고 건수·승인 전 원문·승인 후 동기화 검증이 일치한다', () => {
    const skyCompact = SKY.replace(' (', '(');
    const grades = ['Unlikely', 'Unlikely (가능성 적음)', 'Probable', 'Probable (상당히 확실함)'] as const;
    const modes = [
      { name: 'spaced', subject: SKY },
      { name: 'compact', subject: skyCompact },
    ] as const;
    const orders = [
      { name: 'both', drugs: [SKY, SKY_B], expectedDrug: SKY, expectedGrade: 'Probable' },
      { name: 'reverse', drugs: [SKY_B, SKY], expectedDrug: SKY, expectedGrade: 'Unlikely' },
      { name: 'absent', drugs: [SKY_B, SEA], expectedDrug: null, expectedGrade: null },
    ] as const;

    for (const mode of modes) {
      for (const order of orders) {
        for (const grade of grades) {
          const pairs = order.drugs.map((drug, idx) => makePair(drug, idx === 0 ? PROBABLE : UNLIKELY, `p_${mode.name}_${order.name}_${idx}`));
          const evalSummary = { ...createBlankCase().evalSummary, who: pairs[0].who, pairEvals: pairs };
          const text = `${mode.subject}의 ${TERM}은 WHO-UMC ${grade}로 판단한다.`;
          expect(matchPairForSentence(text, pairs)?.drug ?? null, `${mode.name}-${order.name}-${grade}`).toBe(order.expectedDrug);

          const expectAlert = Boolean(order.expectedGrade) && !grade.startsWith(order.expectedGrade!);
          const guardWarnings = new Set<string>();
          const guard = applyReviewCausalityGuardrails({ ...createBlankCase(), evalSummary, opinion: text }, pairs, guardWarnings);
          expect(guard.working.opinion).toBe(text);
          expect(guard.conflicts).toHaveLength(expectAlert ? 1 : 0);
          if (expectAlert) {
            expect(guard.conflicts[0].drug).toBe(order.expectedDrug);
            expect(guard.conflicts[0].autoFixable).toBe(true);
            const preview = reconcileOpinionCausality(text, evalSummary, { apply: false });
            const approved = preview.conflicts.filter((c) => c.autoFixable !== false);
            const applied = reconcileOpinionCausality(text, evalSummary, {
              apply: true,
              allowedTargetSignatures: new Set(approved.map(conflictTargetSignature)),
            });
            const appliedConflicts = applied.conflicts.filter((c) => c.applied);
            expect(appliedConflicts).toHaveLength(1);
            expect(verifyOpinionSyncResult({
              beforeOpinion: text,
              afterOpinion: applied.opinion,
              evalSummary,
              approvedConflicts: approved,
              appliedConflicts,
            }).ok).toBe(true);
            expect(applied.opinion).toContain(mode.subject);
          }
        }
      }
    }
  });

  test('전각 괄호·함량 붙임·순서만 교환 대조·복합제 괄호 붙임·제형 표기·타 척도 보존', () => {
    const skyBase = '합성정 하늘 8mg';
    const skyCompact = SKY.replace(' (', '(');
    const skyBCompact = SKY_B.replace(' (', '(');
    const cases: Array<{ label: string; subject: string; drugs: string[]; grade: string; expected: string | null; expectAlert: boolean }> = [
      { label: '순서만 교환 대조 (등급 동일)', subject: skyCompact, drugs: [SKY_B, SKY], grade: 'Probable (상당히 확실함)', expected: SKY, expectAlert: true },
      { label: '전각 괄호 붙임', subject: SKY.replace(' (', '（').replace(')', '）'), drugs: [SKY, SKY_B], grade: 'Unlikely (가능성 적음)', expected: SKY, expectAlert: true },
      { label: '함량 붙임', subject: '합성정 하늘8mg (성분가)', drugs: [SKY, SKY_B], grade: 'Unlikely (가능성 적음)', expected: SKY, expectAlert: true },
      { label: '기본명 vs 명시 성분 (불일치)', subject: skyCompact, drugs: [skyBase, SKY], grade: 'Unlikely (가능성 적음)', expected: SKY, expectAlert: false },
      { label: '기본명 vs 명시 성분 (일치)', subject: skyCompact, drugs: [skyBase, SKY], grade: 'Probable (상당히 확실함)', expected: SKY, expectAlert: true },
      { label: '표 안 괄호 붙임', subject: SKY, drugs: [skyCompact, skyBCompact], grade: 'Unlikely (가능성 적음)', expected: skyCompact, expectAlert: true },
      { label: '복합제 괄호 붙임', subject: '합성복합정 (성분가 8mg)(성분나 4mg)', drugs: ['합성복합정 (성분가 8mg) (성분나 4mg)', '합성복합정 (성분가 8mg) (성분나 2mg)'], grade: 'Unlikely (가능성 적음)', expected: '합성복합정 (성분가 8mg) (성분나 4mg)', expectAlert: true },
      { label: '제형 표기 뒤 조사', subject: `${skyBase} tab`, drugs: [`${skyBase} tab`, SEA], grade: 'Unlikely (가능성 적음)', expected: `${skyBase} tab`, expectAlert: true },
    ];
    for (const tc of cases) {
      const pairs = tc.drugs.map((drug, idx) => makePair(drug, idx === 0 ? PROBABLE : UNLIKELY, `edge_${idx}`));
      const evalSummary = { ...createBlankCase().evalSummary, who: pairs[0].who, pairEvals: pairs };
      const text = `${tc.subject}의 ${TERM}은 WHO-UMC ${tc.grade}로 판단한다.`;
      expect(matchPairForSentence(text, pairs)?.drug ?? null, tc.label).toBe(tc.expected);
      const guard = applyReviewCausalityGuardrails({ ...createBlankCase(), evalSummary, opinion: text }, pairs, new Set());
      expect(guard.conflicts, tc.label).toHaveLength(tc.expectAlert ? 1 : 0);
      if (tc.expectAlert) {
        expect(guard.conflicts[0].drug, tc.label).toBe(tc.expected);
        expect(guard.conflicts[0].autoFixable, tc.label).toBe(true);
      }
    }

    // 붙임 표기 승인 동기화 시 다른 약 문장과 한국형·Naranjo 원문 보존
    const pairs = [
      makePair(SKY, PROBABLE, 'c0', { kor: '7점 (Probable)', naranjo: '6점 (Probable)' }),
      makePair(SKY_B, UNLIKELY, 'c1', { kor: '-1점 (Unlikely)', naranjo: '0점 (Doubtful)' }),
    ];
    const opinion = [
      `${skyCompact}의 ${TERM}은 WHO-UMC Unlikely (가능성 적음)로 판단한다.`,
      `${skyBCompact}의 ${TERM}은 WHO-UMC Unlikely (가능성 적음)로 판단한다.`,
      `${skyCompact} 한국형 7점 (Probable), Naranjo 6점 (Probable).`,
    ].join('\n');
    const evalSummary = { ...createBlankCase().evalSummary, who: PROBABLE, pairEvals: pairs };
    const preview = reconcileOpinionCausality(opinion, evalSummary, { apply: false });
    expect(preview.conflicts.map((c) => [c.drug, c.autoFixable])).toEqual([[SKY, true]]);
    const approved = preview.conflicts.filter((c) => c.autoFixable !== false);
    const applied = reconcileOpinionCausality(opinion, evalSummary, {
      apply: true,
      allowedTargetSignatures: new Set(approved.map(conflictTargetSignature)),
    });
    expect(verifyOpinionSyncResult({
      beforeOpinion: opinion,
      afterOpinion: applied.opinion,
      evalSummary,
      approvedConflicts: approved,
      appliedConflicts: applied.conflicts.filter((c) => c.applied),
    }).ok).toBe(true);
    const lines = applied.opinion.split('\n');
    expect(lines[0]).toBe(`${skyCompact}의 ${TERM}은 WHO-UMC Probable (상당히 확실함)로 판단한다.`);
    expect(lines[1]).toBe(`${skyBCompact}의 ${TERM}은 WHO-UMC Unlikely (가능성 적음)로 판단한다.`);
    expect(lines[2]).toBe(`${skyCompact} 한국형 7점 (Probable), Naranjo 6점 (Probable).`);
  });
});
