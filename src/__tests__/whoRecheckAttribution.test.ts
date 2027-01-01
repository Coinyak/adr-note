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

  test.each([
    { key: 'differentBrand', opinion: '모의약 솔잎 5mg의 발진은 WHO-UMC Probable로 판단한다.' },
    { key: 'differentEvent', opinion: '시험정 여울 10mg (성분나)의 두통은 WHO-UMC Probable로 판단한다.' },
    { key: 'bothDifferent', opinion: '모의약 솔잎 5mg의 두통은 WHO-UMC Probable로 판단한다.' },
    { key: 'mixedDate', opinion: '시험정 여울 10mg (성분가, 검토일 3월 5일)의 발진은 WHO-UMC Probable로 판단한다.' },
    { key: 'brandNoStrengthDiffEvent', opinion: '시험정 노을의 두통은 WHO-UMC Probable로 판단한다.' },
    { key: 'colonHeader', opinion: '모의약 솔잎 5mg — 두통: WHO-UMC Probable로 판단한다.' },
    { key: 'objectParticle', opinion: '모의약 솔잎의 두통을 WHO-UMC Probable로 판단한다.' },
    { key: 'partialScopeDrug', opinion: '일부 약제는 WHO-UMC Probable로 판단한다.' },
    { key: 'partialScopePair', opinion: '일부 쌍만 WHO-UMC Probable로 판단한다.' },
  ])('독립 음성 대조($key): 잘못된 충돌·opinionFix·opinion_fix_incomplete 0건 및 원문 불변', async ({ opinion }) => {
    const targetDrug = '시험정 여울 10mg (성분나)';
    const calls: string[] = [];
    const result = await recheckGrades({
      source: `${targetDrug} 투여 후 발진 발생. 중단 후 경과 미상.`,
      pairs: [makePair(targetDrug)],
      rows: makeRows([targetDrug]),
      evaluator: createBlankCase(),
      who: 'Probable',
      opinion,
      ask: async (_, kind) => {
        calls.push(kind ?? 'recheck');
        return JSON.stringify(
          kind === 'opinion'
            ? { sentences: [{ before: opinion, after: opinion.replace('Probable', 'Possible') }] }
            : { check: '중단 후 경과 미상', who: 'Possible' },
        );
      },
    });
    expect(calls).toEqual(['recheck']);
    expect(result.opinion).toBe(opinion);
    expect((result.opinionEvents ?? []).filter((e) => e.kind === 'opinion_fix_incomplete')).toHaveLength(0);
    expect(namesOldGrade(opinion, [{ drug: targetDrug, term: TERM, from: 'Probable', to: 'Possible' }], [makePair(targetDrug)])).toBe(false);
  });

  test('날짜만 있는 대조군(검토일 3월 5일)은 자동 수정 권한을 확대하지 않고 원문을 보존한다', async () => {
    const targetDrug = '시험정 여울 10mg (성분나)';
    const opinion = `${targetDrug} (검토일 3월 5일)의 발진은 WHO-UMC Probable로 판단한다.`;
    const report = applyOpinionSentencesWithReport(
      opinion,
      [{ before: opinion, after: opinion.replace('Probable', 'Possible') }],
      {
        changed: [{ drug: targetDrug, term: TERM, from: 'Probable', to: 'Possible' }],
        pairs: [makePair(targetDrug)],
      },
    );
    expect(report.appliedCount).toBe(0);
    expect(report.opinion).toBe(opinion);
  });

  test('다중 쌍 총괄 치환 보류: 같은 최종 등급 우연 일치·제3 등급 잔류·다른 출발 등급·잠금 유지', async () => {
    const drugA = '시험정 여울 10mg (성분나)';
    const drugB = '모의약 솔잎 5mg';
    const generic = 'WHO-UMC Probable로 판단한다.';

    // (a) 두 쌍이 우연히 같은 최종 등급(Possible)이지만 한 쌍만 Probable → Possible 이동
    {
      const pairs = [makePair(drugA, 'Probable'), makePair(drugB, 'Possible')];
      const calls: string[] = [];
      const res = await recheckGrades({
        source: `${drugA} 및 ${drugB} 발진. 중단 후 경과 미상.`,
        pairs,
        rows: makeRows([drugA, drugB]),
        evaluator: createBlankCase(),
        who: 'Probable',
        opinion: generic,
        ask: async (_, kind) => {
          calls.push(kind ?? 'recheck');
          return JSON.stringify({
            pairs: [
              { drug: drugA, reaction: TERM, check: '미상', who: 'Possible' },
              { drug: drugB, reaction: TERM, check: '유지', who: 'Possible' },
            ],
          });
        },
      });
      expect(calls).toEqual(['recheck']);
      expect(res.opinion).toBe(generic);
    }

    // (b) 한 쌍은 Probable → Possible, 다른 쌍은 제3 등급(Unlikely) 유지
    {
      const pairs = [makePair(drugA, 'Probable'), makePair(drugB, 'Unlikely')];
      const calls: string[] = [];
      const res = await recheckGrades({
        source: `${drugA} 및 ${drugB} 발진. 중단 후 경과 미상.`,
        pairs,
        rows: makeRows([drugA, drugB]),
        evaluator: createBlankCase(),
        who: 'Probable',
        opinion: generic,
        ask: async (_, kind) => {
          calls.push(kind ?? 'recheck');
          return JSON.stringify({
            pairs: [
              { drug: drugA, reaction: TERM, check: '미상', who: 'Possible' },
              { drug: drugB, reaction: TERM, check: '유지', who: 'Unlikely' },
            ],
          });
        },
      });
      expect(calls).toEqual(['recheck']);
      expect(res.opinion).toBe(generic);
    }

    // (c) 서로 다른 출발 등급(Certain → Possible, Probable → Possible)
    {
      const pairs = [makePair(drugA, 'Certain'), makePair(drugB, 'Probable')];
      const calls: string[] = [];
      const res = await recheckGrades({
        source: `${drugA} 및 ${drugB} 발진. 중단 후 경과 미상.`,
        pairs,
        rows: makeRows([drugA, drugB]),
        evaluator: createBlankCase(),
        who: 'Certain',
        opinion: generic,
        ask: async (_, kind) => {
          calls.push(kind ?? 'recheck');
          return JSON.stringify({
            pairs: [
              { drug: drugA, reaction: TERM, check: '미상', who: 'Possible' },
              { drug: drugB, reaction: TERM, check: '미상', who: 'Possible' },
            ],
          });
        },
      });
      expect(calls).toEqual(['recheck']);
      expect(res.opinion).toBe(generic);
    }

    // (d) 한 쌍 잠금 유지 + 다른 쌍만 이동 → 총괄 문장 보류, 특정 쌍 문장은 수정 유지
    {
      const evaluator = createBlankCase();
      evaluator.evalSummary.pairEvals = [{
        id: 'locked_b',
        drug: drugB,
        term: TERM,
        who: 'Probable',
        whoLocked: true,
        kor: '미평가',
        naranjo: '미평가',
        ctcae: '미평가',
        sae: '비중대',
        outcome: '',
        source: 'ai',
      }];
      const specificLine = `${drugA}의 발진은 WHO-UMC Probable로 판단한다.`;
      const opinion = `${generic}\n${specificLine}`;
      const calls: string[] = [];
      const res = await recheckGrades({
        source: `${drugA} 및 ${drugB} 발진. 중단 후 경과 미상.`,
        pairs: [makePair(drugA, 'Probable'), makePair(drugB, 'Probable')],
        rows: makeRows([drugA, drugB]),
        evaluator,
        who: 'Probable',
        opinion,
        ask: async (_, kind) => {
          calls.push(kind ?? 'recheck');
          return JSON.stringify(
            kind === 'opinion'
              ? { sentences: [{ before: specificLine, after: specificLine.replace('Probable', 'Possible') }] }
              : { pairs: [{ drug: drugA, reaction: TERM, check: '미상', who: 'Possible' }] },
          );
        },
      });
      expect(calls).toEqual(['recheck', 'opinion']);
      expect(res.opinion).toBe(`${generic}\n${specificLine.replace('Probable', 'Possible')}`);
    }

    // CO₂ · 10⁹/L · 괄호 · 줄바꿈 보존
    const rich = `CO₂ 40mmHg, 백혈구 10⁹/L (참고치 내).\n${drugA}의 발진은 WHO-UMC Probable로 판단한다.`;
    const richRep = applyOpinionSentencesWithReport(
      rich,
      [{ before: `${drugA}의 발진은 WHO-UMC Probable로 판단한다.`, after: `${drugA}의 발진은 WHO-UMC Possible로 판단한다.` }],
      { changed: [{ drug: drugA, term: TERM, from: 'Probable', to: 'Possible' }], pairs: [makePair(drugA)] },
    );
    expect(richRep.appliedCount).toBe(1);
    expect(richRep.opinion).toBe(`CO₂ 40mmHg, 백혈구 10⁹/L (참고치 내).\n${drugA}의 발진은 WHO-UMC Possible로 판단한다.`);
  });
});
