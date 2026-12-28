import { describe, expect, test } from 'vitest';
import { createBlankCase } from '../data/seedCases';
import { reconcileOpinionCausality } from '../domain/evalChecklistOpinion';
import { extractWhoMentions } from '../domain/opinionGradeContext';

/** 검토의견에서 다른 척도에 붙은 등급 말을 WHO-UMC 등급으로 읽지 않는다. 문장은 모두 합성이다. */
const compare = (opinion: string, who: string, apply = false) =>
  reconcileOpinionCausality(opinion, { ...createBlankCase().evalSummary, who, kor: '미평가', naranjo: '미평가' }, { apply });
const grades = (text: string) => extractWhoMentions(text).map((mention) => mention.grade);

describe('다른 척도의 등급', () => {
  test.each([
    ['같은 문장에서 나란히 적음', '시간관계가 맞아 WHO-UMC Possible, Naranjo Probable (점수 7)로 판단됩니다.'],
    ['WHO-UMC 등급은 우리말로만 적음', "WHO-UMC에 따르면 '가능함' 수준으로 평가된다. Naranjo 점수는 7점으로 'Probable'로 평가된다."],
    ['소수점이 있는 척도 이름 뒤', 'WHO-UMC Possible로 평가한다. 한국형 v2.0 기준으로는 Probable로 평가한다.'],
    ['Naranjo를 먼저 적음', 'Naranjo는 5점으로 Probable이며 WHO-UMC는 Possible이다.'],
  ])('%s: 표와 다르다고 알리지 않는다', (_name, opinion) => {
    const result = compare(opinion, 'Possible (가능함)');
    expect(result.warnings).toEqual([]);
    expect(result.conflicts).toEqual([]);
  });

  test('표에 맞추기를 눌러도 Naranjo 등급은 바꾸지 않는다', () => {
    const opinion = "WHO-UMC에 따르면 '가능함' 수준이다. Naranjo는 7점으로 Probable로 평가된다.";
    expect(compare(opinion, 'Possible (가능함)', true).opinion).toBe(opinion);
  });
});

describe('WHO-UMC 등급은 지금처럼 읽는다', () => {
  test.each([
    ['WHO-UMC 바로 뒤', 'WHO-UMC Probable로 평가한다.'],
    ['척도 이름 없이 적은 결론', '중단 뒤 호전되어 Probable로 평가한다.'],
    ['앞 문장에만 다른 척도가 있음', 'Naranjo는 7점이다. 종합하면 Probable로 평가한다.'],
    ['여러 척도를 묶어 한 등급으로 적음', 'WHO-UMC와 Naranjo 기준 모두 Probable로 평가한다.'],
    ['다른 척도 뒤에 WHO-UMC가 다시 나옴', 'Naranjo 7점을 참고하되 WHO-UMC 기준으로는 증상 경과상 Probable로 평가한다.'],
    ['다른 척도 뒤의 인과성 결론', 'Naranjo 7점으로, 인과성은 Probable로 평가한다.'],
    ['다른 척도 뒤의 종합 결론', 'Naranjo 7점이며 종합 평가는 Probable로 판단한다.'],
    ['다른 척도 뒤에 WHO라고만 적음', '한국형 6점이고 WHO 기준으로는 Probable이다.'],
    ['쌍반점 뒤의 결론', 'Naranjo 7점(Probable); 인과성은 Probable로 평가한다.'],
    ['CTCAE 뒤의 결론', 'CTCAE Grade 3이며 인과성은 Probable로 평가한다.'],
  ])('%s: 표와 다르면 알린다', (_name, opinion) => {
    expect(grades(opinion)).toEqual(['Probable']);
    expect(compare(opinion, 'Possible (가능함)').conflicts).toHaveLength(1);
  });
});
