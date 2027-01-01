import { describe, expect, test } from 'vitest';
import { createBlankCase } from '../data/seedCases';
import { KOR_CHECKLIST_LABELS, NARANJO_CHECKLIST_LABELS } from '../domain/causalityScoring';
import { recheckGrades } from '../workspace/ai/gradeRecheck';
import { applyOpinionSentencesWithReport, namesOldGrade } from '../workspace/ai/gradeRecheckOpinion';

const TERM = '발진';
const SKY_B = '합성정 하늘 8mg (성분나)';
const SKY_A = '합성정 하늘 8mg (성분가)';
const SKY_B_4 = '합성정 하늘 4mg (성분나)';
const SEA = '가상약 바다 8mg';

const makeItems = (labels: readonly string[], slot: number, score: number) =>
  labels.map((label, i) => ({
    label,
    state: i === slot ? ('ok' as const) : ('na' as const),
    score: i === slot ? score : 0,
    note: '합성 근거',
  }));

const makePair = (drug: string, who = 'Probable', term = TERM) => ({
  drug,
  term,
  who,
  korItems: makeItems(KOR_CHECKLIST_LABELS, 0, 3),
  naranjoItems: makeItems(NARANJO_CHECKLIST_LABELS, 1, 2),
});

const makeRows = (drugs: string[], terms: string[] = [TERM]) => ({
  adrRows: terms.map((term) => ({ term, meddra: '', startDate: '', endDate: '', timeNote: '', outcome: '알 수 없음', sae: '', action: '' })),
  suspectRows: drugs.map((drug) => ({
    drug,
    kpicQuery: '',
    dose: '',
    doseNote: '',
    freq: '',
    interval: '',
    startDate: '',
    endDate: '',
    indication: '',
    meddraCode: '',
    action: '투여중지',
    rechallenge: '',
    lot: '',
  })),
  concomRows: [],
});

describe('WHO 등급 재확인 전 귀속 확정 및 opinionFix 호출·안전 경계', () => {
  test.each([
    { key: 'matching', prefix: '합성정 하늘 8mg(성분나)의 발진은 ', expectFix: true },
    { key: 'conflictingIngredient', prefix: '합성정 하늘 8mg(성분가)의 발진은 ', expectFix: false },
    { key: 'conflictingStrength', prefix: '합성정 하늘 4mg(성분나)의 발진은 ', expectFix: false },
    { key: 'caseConclusion', prefix: '', expectFix: true },
  ])('$key: 재확인 뒤 필요한 경우에만 opinionFix를 1회 호출한다', async ({ prefix, expectFix }) => {
    const opinion = `${prefix}WHO-UMC Probable로 판단한다.`;
    const after = opinion.replace('Probable', 'Possible');
    const calls: string[] = [];
    const result = await recheckGrades({
      source: `${SKY_B} 투여 후 발진 발생. 중단 후 경과 미상.`,
      pairs: [makePair(SKY_B)],
      rows: makeRows([SKY_B]),
      evaluator: createBlankCase(),
      who: 'Probable',
      opinion,
      ask: async (_, kind) => {
        calls.push(kind ?? 'grade');
        return JSON.stringify(
          kind === 'opinion'
            ? { sentences: [{ before: opinion, after }] }
            : { check: '중단 후 경과 미상', who: 'Possible' },
        );
      },
    });
    expect(result.who).toBe('Possible');
    expect(calls[0]).toBe('grade');
    expect(calls).toEqual(expectFix ? ['grade', 'opinion'] : ['grade']);
    expect(result.opinion).toBe(expectFix ? after : opinion);
    expect((result.opinionEvents ?? []).filter((e) => e.kind === 'opinion_fix_incomplete')).toHaveLength(0);
  });

  test('모든 쌍 동일 방향 변경과 미변경 쌍 혼재를 구분해 불필요한 opinionFix를 막는다', async () => {
    // 모든 쌍이 Probable → Possible로 변경된 경우 총괄 결론 수정 허용
    {
      const opinion = 'WHO-UMC Probable로 판단한다.';
      const after = 'WHO-UMC Possible로 판단한다.';
      const calls: string[] = [];
      const result = await recheckGrades({
        source: `${SKY_B} 및 ${SEA} 투여 후 발진. 중단 후 경과 미상.`,
        pairs: [makePair(SKY_B), makePair(SEA)],
        rows: makeRows([SKY_B, SEA]),
        evaluator: createBlankCase(),
        who: 'Probable',
        opinion,
        ask: async (_, kind) => {
          calls.push(kind ?? 'grade');
          return JSON.stringify(
            kind === 'opinion'
              ? { sentences: [{ before: opinion, after }] }
              : {
                  pairs: [
                    { drug: SKY_B, reaction: TERM, check: '중단 후 경과 미상', who: 'Possible' },
                    { drug: SEA, reaction: TERM, check: '중단 후 경과 미상', who: 'Possible' },
                  ],
                },
          );
        },
      });
      expect(calls).toEqual(['grade', 'opinion']);
      expect(result.opinion).toBe(after);
    }

    // SKY_B만 Possible로 변경, SEA는 Probable 유지 → SEA 문장·총괄 결론은 opinionFix 0회
    {
      const seaLine = `${SEA}의 발진은 WHO-UMC Probable로 판단한다.`;
      const calls: string[] = [];
      const result = await recheckGrades({
        source: `${SKY_B} 및 ${SEA} 투여 후 발진. 중단 후 경과 미상.`,
        pairs: [makePair(SKY_B), makePair(SEA)],
        rows: makeRows([SKY_B, SEA]),
        evaluator: createBlankCase(),
        who: 'Probable',
        opinion: seaLine,
        ask: async (_, kind) => {
          calls.push(kind ?? 'grade');
          return JSON.stringify({
            pairs: [
              { drug: SKY_B, reaction: TERM, check: '중단 후 경과 미상', who: 'Possible' },
              { drug: SEA, reaction: TERM, check: '유지', who: 'Probable' },
            ],
          });
        },
      });
      expect(calls).toEqual(['grade']);
      expect(result.opinion).toBe(seaLine);
      expect((result.opinionEvents ?? []).filter((e) => e.kind === 'opinion_fix_incomplete')).toHaveLength(0);
    }

    // 두 문장 중 한 문장만 대상(다른 문장은 명시적 타 약) → 대상 문장만 변경
    {
      const otherLine = `${SKY_A}의 발진은 WHO-UMC Probable로 판단한다.`;
      const targetLine = `${SKY_B}의 발진은 WHO-UMC Probable로 판단한다.`;
      const targetAfter = `${SKY_B}의 발진은 WHO-UMC Possible로 판단한다.`;
      const opinion = `${otherLine}\n${targetLine}`;
      const calls: string[] = [];
      const result = await recheckGrades({
        source: `${SKY_B} 투여 후 발진. 중단 후 경과 미상.`,
        pairs: [makePair(SKY_B)],
        rows: makeRows([SKY_B]),
        evaluator: createBlankCase(),
        who: 'Probable',
        opinion,
        ask: async (_, kind) => {
          calls.push(kind ?? 'grade');
          return JSON.stringify(
            kind === 'opinion'
              ? { sentences: [{ before: targetLine, after: targetAfter }] }
              : { check: '중단 후 경과 미상', who: 'Possible' },
          );
        },
      });
      expect(calls).toEqual(['grade', 'opinion']);
      expect(result.opinion).toBe(`${otherLine}\n${targetAfter}`);
      expect((result.opinionEvents ?? []).filter((e) => e.kind === 'opinion_fix_incomplete')).toHaveLength(0);
    }
  });

  test('namesOldGrade는 타 약·타 용량·인용과 달리 동일 성분·총괄 결론만 감지하고 안전 치환은 원문 단위를 보존한다', () => {
    const changed = [{ drug: SKY_B, term: TERM, from: 'Probable', to: 'Possible' }];
    const pairs = [makePair(SKY_B)];
    expect(namesOldGrade(`${SKY_A}의 발진은 WHO-UMC Probable로 판단한다.`, changed, pairs)).toBe(false);
    expect(namesOldGrade(`${SKY_B_4}의 발진은 WHO-UMC Probable로 판단한다.`, changed, pairs)).toBe(false);
    expect(namesOldGrade(`${SKY_B.replace(' (', '(')}의 발진은 WHO-UMC Probable로 판단한다.`, changed, pairs)).toBe(true);
    expect(namesOldGrade('WHO-UMC Probable로 판단한다.', changed, pairs)).toBe(true);

    // 안전 치환: 줄바꿈, 10⁹/L, 인용·가정·부정·동일 문장 반복·타 약 보존
    const sameRepeated = `${SKY_B}의 발진은 WHO-UMC Probable로 판단한다.\n${SKY_B}의 발진은 WHO-UMC Probable로 판단한다.`;
    const repeatReport = applyOpinionSentencesWithReport(
      sameRepeated,
      [{ before: `${SKY_B}의 발진은 WHO-UMC Probable로 판단한다.`, after: `${SKY_B}의 발진은 WHO-UMC Possible로 판단한다.` }],
      { changed, pairs },
    );
    expect(repeatReport.appliedCount).toBe(0);
    expect(repeatReport.opinion).toBe(sameRepeated);

    const withLabUnit = `호중구 10⁹/L 유지.\n${SKY_A}의 발진은 WHO-UMC Probable로 판단한다.\n${SKY_B}의 발진은 WHO-UMC Probable로 판단한다.`;
    const labReport = applyOpinionSentencesWithReport(
      withLabUnit,
      [
        { before: `${SKY_A}의 발진은 WHO-UMC Probable로 판단한다.`, after: `${SKY_A}의 발진은 WHO-UMC Possible로 판단한다.` },
        { before: `${SKY_B}의 발진은 WHO-UMC Probable로 판단한다.`, after: `${SKY_B}의 발진은 WHO-UMC Possible로 판단한다.` },
      ],
      { changed, pairs },
    );
    expect(labReport.appliedCount).toBe(1);
    expect(labReport.rejectedCount).toBe(1);
    expect(labReport.opinion).toBe(
      `호중구 10⁹/L 유지.\n${SKY_A}의 발진은 WHO-UMC Probable로 판단한다.\n${SKY_B}의 발진은 WHO-UMC Possible로 판단한다.`,
    );

    const quotesAndMixed = [
      '기존 기록에는 "WHO-UMC Probable로 판단한다."라고 적혀 있다.',
      '만약 재투여 시 재발하면 WHO-UMC Probable로 판단한다.',
      'WHO-UMC Probable는 아니다.',
      'WHO-UMC 및 Naranjo 모두 Probable로 판단한다.',
    ];
    for (const q of quotesAndMixed) {
      const rep = applyOpinionSentencesWithReport(
        q,
        [{ before: q, after: q.replace('Probable', 'Possible') }],
        { changed, pairs },
      );
      expect(rep.opinion, q).toBe(q);
      expect(rep.appliedCount, q).toBe(0);
    }

    // 분리된 척도 병기(WHO-UMC와 Naranjo 6점)는 WHO 등급만 갱신하고 Naranjo 6점은 원문 보존한다.
    const separateScales = 'WHO-UMC Probable 및 Naranjo 6점으로 판단한다.';
    const separateRep = applyOpinionSentencesWithReport(
      separateScales,
      [{ before: separateScales, after: separateScales.replace('Probable', 'Possible') }],
      { changed, pairs },
    );
    expect(separateRep.appliedCount).toBe(1);
    expect(separateRep.opinion).toBe('WHO-UMC Possible 및 Naranjo 6점으로 판단한다.');
  });
});
