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
import { matchDrugInSentence } from '../utils/drugNameMatch';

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

  test('단위 분모 뒤 조사(10mg/ml의, 10mg/포의, 10mg/5ml의, 10mg/μL의)와 검토일 괄호를 약물 범위와 정확히 분리한다', () => {
    // unit, unit-other
    for (const drugs of [['합성정 하늘 10mg/ml', '합성정 하늘 10mg'], ['합성정 하늘 10mg/ml', SEA]]) {
      const pairs = drugs.map((drug, idx) => makePair(drug, idx === 0 ? PROBABLE : UNLIKELY, `u_${idx}`));
      const evalSummary = { ...createBlankCase().evalSummary, who: pairs[0].who, pairEvals: pairs };
      const text = `합성정 하늘 10mg/ml의 ${TERM}은 WHO-UMC ${UNLIKELY}로 판단한다.`;
      expect(matchDrugInSentence(text, '합성정 하늘 10mg/ml', TERM)).toBe('exact');
      expect(matchPairForSentence(text, pairs)?.drug).toBe('합성정 하늘 10mg/ml');
      const guard = applyReviewCausalityGuardrails({ ...createBlankCase(), evalSummary, opinion: text }, pairs, new Set());
      expect(guard.conflicts).toHaveLength(1);
      expect(guard.conflicts[0].drug).toBe('합성정 하늘 10mg/ml');
      expect(guard.working.opinion).toBe(text);

      const preview = reconcileOpinionCausality(text, evalSummary, { apply: false });
      const approved = preview.conflicts.filter((c) => c.autoFixable !== false);
      const applied = reconcileOpinionCausality(text, evalSummary, {
        apply: true,
        allowedTargetSignatures: new Set(approved.map(conflictTargetSignature)),
      });
      expect(verifyOpinionSyncResult({
        beforeOpinion: text,
        afterOpinion: applied.opinion,
        evalSummary,
        approvedConflicts: approved,
        appliedConflicts: applied.conflicts.filter((c) => c.applied),
      }).ok).toBe(true);
    }

    // 비ASCII·숫자 분모
    for (const unitDrug of ['합성정 하늘 10mg/포', '합성정 하늘 10mg/5ml', '합성정 하늘 10mg/μL']) {
      const pairs = [makePair(unitDrug, PROBABLE, 'nu0'), makePair(SEA, UNLIKELY, 'nu1')];
      const text = `${unitDrug}의 ${TERM}은 WHO-UMC ${UNLIKELY}로 판단한다.`;
      expect(matchPairForSentence(text, pairs)?.drug, unitDrug).toBe(unitDrug);
      const guard = applyReviewCausalityGuardrails(
        { ...createBlankCase(), evalSummary: { ...createBlankCase().evalSummary, who: PROBABLE, pairEvals: pairs }, opinion: text },
        pairs,
        new Set(),
      );
      expect(guard.conflicts, unitDrug).toHaveLength(1);
      expect(guard.conflicts[0].drug, unitDrug).toBe(unitDrug);
    }

    // unit-absent
    {
      const pairs = [makePair('합성정 하늘 10mg', PROBABLE, 'ua0'), makePair(SEA, UNLIKELY, 'ua1')];
      const text = `합성정 하늘 10mg/ml의 ${TERM}은 WHO-UMC ${UNLIKELY}로 판단한다.`;
      expect(matchPairForSentence(text, pairs)).toBeNull();
      const guard = applyReviewCausalityGuardrails(
        { ...createBlankCase(), evalSummary: { ...createBlankCase().evalSummary, who: PROBABLE, pairEvals: pairs }, opinion: text },
        pairs,
        new Set(),
      );
      expect(guard.conflicts).toHaveLength(0);
      expect(guard.working.opinion).toBe(text);
    }

    // date: (검토일 2월 1일)은 약물 범위에 포함하지 않되 자동 수리 권한은 넓히지 않는다.
    {
      const pairs = [makePair(SKY, PROBABLE, 'd0'), makePair(SEA, UNLIKELY, 'd1')];
      const text = `${SKY} (검토일 2월 1일)의 ${TERM}은 WHO-UMC ${UNLIKELY}로 판단한다.`;
      expect(matchPairForSentence(text, pairs)?.drug).toBe(SKY);
      const evalSummary = { ...createBlankCase().evalSummary, who: PROBABLE, pairEvals: pairs };
      const guard = applyReviewCausalityGuardrails({ ...createBlankCase(), evalSummary, opinion: text }, pairs, new Set());
      expect(guard.conflicts).toHaveLength(1);
      expect(guard.conflicts[0].drug).toBe(SKY);
      expect(guard.conflicts[0].autoFixable).toBe(false);
      expect(guard.working.opinion).toBe(text);
      const applied = reconcileOpinionCausality(text, evalSummary, { apply: true });
      expect(applied.opinion).toBe(text);
    }

    // 대조: 숫자가 있는 성분명·제형·진짜 다른 성분은 날짜 괄호로 오인하지 않는다.
    for (const keptParen of ['(비타민 B12)', '(5-FU)', '(서방정)', '(성분나)']) {
      const target = `신규정 솔바람 10mg ${keptParen}`;
      const pairs = [makePair(target, PROBABLE, 'kp0'), makePair('신규정 솔바람 10mg', UNLIKELY, 'kp1')];
      expect(matchPairForSentence(`${target}의 ${TERM}은 WHO-UMC ${UNLIKELY}로 판단한다.`, pairs)?.drug, keptParen).toBe(target);
      expect(matchPairForSentence(`신규정 솔바람 10mg (다른성분 2)의 ${TERM}은 WHO-UMC ${UNLIKELY}로 판단한다.`, [makePair('신규정 솔바람 10mg (성분가)', PROBABLE, 'kp2')]), `other ${keptParen}`).toBeNull();
    }
  });

  test('단일 쌍·동일 등급 다중 쌍에서도 명시된 타 약 의견은 경고·수정이 0건이다', () => {
    const skyCompact = SKY.replace(' (', '(');
    // absent-single
    {
      const pairs = [makePair(SKY_B, PROBABLE, 'as0')];
      const evalSummary = { ...createBlankCase().evalSummary, who: PROBABLE, pairEvals: pairs };
      const text = `${skyCompact}의 ${TERM}은 WHO-UMC ${UNLIKELY}로 판단한다.`;
      expect(matchPairForSentence(text, pairs)).toBeNull();
      const warnings = new Set<string>();
      const guard = applyReviewCausalityGuardrails({ ...createBlankCase(), evalSummary, opinion: text }, pairs, warnings);
      expect(guard.conflicts).toHaveLength(0);
      expect(guard.working.opinion).toBe(text);
    }
    // absent-agree
    {
      const pairs = [makePair(SKY_B, PROBABLE, 'aa0'), makePair(SEA, PROBABLE, 'aa1')];
      const evalSummary = { ...createBlankCase().evalSummary, who: PROBABLE, pairEvals: pairs };
      const text = `${skyCompact}의 ${TERM}은 WHO-UMC ${UNLIKELY}로 판단한다.`;
      expect(matchPairForSentence(text, pairs)).toBeNull();
      const warnings = new Set<string>();
      const guard = applyReviewCausalityGuardrails({ ...createBlankCase(), evalSummary, opinion: text }, pairs, warnings);
      expect(guard.conflicts).toHaveLength(0);
      expect(guard.working.opinion).toBe(text);
    }
    // 2문장 혼재: 타 약 문장 + 실제 충돌 문장 → 충돌 문장 1건만 경고·수정
    {
      const pairs = [makePair(SKY_B, PROBABLE, 'mix0'), makePair(SEA, PROBABLE, 'mix1')];
      const evalSummary = { ...createBlankCase().evalSummary, who: PROBABLE, pairEvals: pairs };
      const otherLine = `${skyCompact}의 ${TERM}은 WHO-UMC ${UNLIKELY}로 판단한다.`;
      const targetLine = `${SKY_B}의 ${TERM}은 WHO-UMC ${UNLIKELY}로 판단한다.`;
      const text = `${otherLine}\n${targetLine}`;
      const preview = reconcileOpinionCausality(text, evalSummary, { apply: false });
      expect(preview.conflicts).toHaveLength(1);
      expect(preview.conflicts[0].drug).toBe(SKY_B);
      const allowed = new Set(preview.conflicts.filter((c) => c.autoFixable !== false).map(conflictTargetSignature));
      const applied = reconcileOpinionCausality(text, evalSummary, { apply: true, allowedTargetSignatures: allowed });
      expect(applied.opinion).toBe(`${otherLine}\n${SKY_B}의 ${TERM}은 WHO-UMC ${PROBABLE}로 판단한다.`);
    }
  });

  test('인라인 복합제 역순(inline-swap)·브랜드 접두 3성분 6순열 귀속 및 실제 짝 교환(inline-conflict) 분리', () => {
    // bare inline-swap & inline-conflict
    const bare = '성분가 8mg + 성분나 4mg';
    const bareSwap = '성분나 4mg + 성분가 8mg';
    const bareConflict = '성분나 8mg + 성분가 4mg';
    {
      const pairs = [makePair(bare, PROBABLE, 'is0'), makePair(SEA, UNLIKELY, 'is1')];
      const evalSummary = { ...createBlankCase().evalSummary, who: PROBABLE, pairEvals: pairs };
      const swapText = `${bareSwap}의 ${TERM}은 WHO-UMC ${UNLIKELY}로 판단한다.`;
      expect(matchPairForSentence(swapText, pairs)?.drug).toBe(bare);
      const guard = applyReviewCausalityGuardrails({ ...createBlankCase(), evalSummary, opinion: swapText }, pairs, new Set());
      expect(guard.conflicts).toHaveLength(1);
      expect(guard.conflicts[0].drug).toBe(bare);

      const conflictText = `${bareConflict}의 ${TERM}은 WHO-UMC ${UNLIKELY}로 판단한다.`;
      expect(matchPairForSentence(conflictText, pairs)).toBeNull();
      const conflictGuard = applyReviewCausalityGuardrails({ ...createBlankCase(), evalSummary, opinion: conflictText }, pairs, new Set());
      expect(conflictGuard.conflicts).toHaveLength(0);
      expect(conflictGuard.working.opinion).toBe(conflictText);
    }

    // 브랜드 접두 3성분 6순열
    const brand = '신규정 솔바람';
    const comps = ['염산 알파 12.5mg', '말레산 베타 5mg', '시트르산 감마 2.5mg'];
    const tableDrug = `${brand} ${comps.join(' + ')}`;
    const pairs = [makePair(tableDrug, PROBABLE, 'b0'), makePair(SEA, UNLIKELY, 'b1')];
    for (const perm of [[0, 1, 2], [0, 2, 1], [1, 0, 2], [1, 2, 0], [2, 0, 1], [2, 1, 0]]) {
      const mentioned = `${brand} ${perm.map((i) => comps[i]).join(' + ')}`;
      const text = `${mentioned}의 ${TERM}은 WHO-UMC ${UNLIKELY}로 판단한다.`;
      expect(matchPairForSentence(text, pairs)?.drug, mentioned).toBe(tableDrug);
    }

    // 복합제 + 단일제(성분 1개 공유) 모호/오귀속 방지
    {
      const combo = '성분가 8mg + 성분나 4mg';
      const single = '성분가 8mg';
      const sharedPairs = [makePair(combo, PROBABLE, 'sh0'), makePair(single, UNLIKELY, 'sh1')];
      expect(matchPairForSentence(`${single}의 ${TERM}은 WHO-UMC ${PROBABLE}로 판단한다.`, sharedPairs)?.drug).toBe(single);
      expect(matchPairForSentence(`${combo}의 ${TERM}은 WHO-UMC ${UNLIKELY}로 판단한다.`, sharedPairs)?.drug).toBe(combo);
      expect(matchPairForSentence(`${bareSwap}의 ${TERM}은 WHO-UMC ${UNLIKELY}로 판단한다.`, sharedPairs)?.drug).toBe(combo);
    }
  });
});

describe('증상만 일치하는 타 약 문장과 대상 약의 WHO 대조', () => {
  const who = 'Possible';
  const pair = makePair(SKY_B, who, 'target');
  const summary = { ...createBlankCase().evalSummary, who, pairEvals: [pair] };
  const target = `${SKY_B}의 발진은 WHO-UMC Probable로 판단한다.`;
  const foreign = '발진과 가상약 바다 4mg의 인과성은 WHO-UMC Possible로 판단한다.';

  test.each([[foreign, target], [target, foreign]])('문장 순서와 관계없이 대상 충돌 보존 %s', (a, b) => {
    const opinion = [a, b].join(' ');
    const result = reconcileOpinionCausality(opinion, summary, { apply: true });
    expect(result.conflicts).toHaveLength(1);
    expect(result.conflicts[0]).toMatchObject({ drug: SKY_B, autoFixable: true });
    expect(result.opinion).toBe(opinion.replace('Probable', who));
  });

  test('타 약 단독 문장은 수정하지 않고 증상 단독 및 명시 대상은 계속 대조한다', () => {
    const unrelated = foreign.replace(who, 'Probable');
    expect(reconcileOpinionCausality(unrelated, summary, { apply: true }).conflicts).toEqual([]);
    for (const subject of ['발진', `발진과 ${SKY_B}의 인과성`]) {
      expect(matchPairForSentence(`${subject}은 WHO-UMC Probable로 판단한다.`, [pair])).toBe(pair);
    }
  });
});
