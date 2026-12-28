import { describe, expect, test } from 'vitest';
import { extractJsonFromReply, parseStepCReply } from '../workspace/ai/longEmrPipelineSupport';

/** 검토의견 단계 답의 괄호가 어긋나도 AI가 쓴 값을 바꾸지 않고 읽는다. 모두 합성 답이다. */
const items = (count: number) => Array.from({ length: count }, (_, index) => ({
  label: `${index + 1}. 문항`,
  state: index === 0 ? 'ok' : 'na',
  score: index === 0 ? 3 : 0,
  note: index === 0 ? '근거 } ] { [ "인용" \\ 끝' : `메모 ${index + 1}`,
}));
const pair = (term: string) => ({ term, drug: '합성약 A', korItems: items(8), naranjoItems: items(10), who: 'Probable' });
const DETAIL = '상세 } 내용 "따옴표" {';
const OPINION = '검토의견 ]} 첫 줄\n둘째 줄';

const j = JSON.stringify;
const pairs = j([pair('오심')]);
const tail = `"detail":${j(DETAIL)},"opinion":${j(OPINION)}`;
const valid = `{"causality":{"pairs":${pairs},"who":"Probable"},${tail}}`;

function expectRead(reply: string) {
  const read = parseStepCReply(reply);
  expect(read.aiWho).toBe('Probable');
  expect(read.detail).toBe(DETAIL);
  expect(read.opinion).toBe(OPINION);
  expect(read.aiPairs).toEqual([pair('오심')]);
}

describe('검토의견 답의 괄호 복구', () => {
  test.each([
    ['정상 형식', valid],
    ['정상 형식 + 최상위 who 중복', `{"causality":{"pairs":${pairs},"who":"Probable"},${tail},"who":"Probable"}`],
    ['causality를 닫는 } 누락', `{"causality":{"pairs":${pairs},"who":"Probable",${tail}}`],
    ['} 누락 + 최상위 who', `{"causality":{"pairs":${pairs},"who":"Probable","who":"Probable",${tail}}`],
    ['코드 펜스 안의 } 누락', `\`\`\`json\n{"causality":{"pairs":${pairs},"who":"Probable",${tail}}\n\`\`\``],
    ['남는 } 때문에 답이 일찍 닫힘', `{"causality":{"pairs":${pairs},"who":"Probable"}},${tail}}`],
    ['쌍 배열 안의 남는 }', `{"causality":{"pairs":[${j(pair('오심'))}}],"who":"Probable"},${tail}}`],
    ['끝의 남는 }', `${valid}}`],
    ['새 형식(pairs·who가 최상위)', `{"pairs":${pairs},"who":"Probable",${tail}}`],
    ['새 형식의 끝 } 누락', `{"pairs":${pairs},"who":"Probable",${tail}`],
    ['새 형식의 who 뒤 남는 }', `{"pairs":${pairs},"who":"Probable"},${tail}}`],
    ['true로 끝난 답의 } 누락', `{"pairs":${pairs},"who":"Probable",${tail},"end":true`],
    ['두 위치의 값이 같음', `{"causality":{"pairs":${pairs},"who":"Probable"},"pairs":${pairs},"who":"Probable",${tail}}`],
  ])('%s', (_name, reply) => {
    expectRead(reply);
  });

  test.each(['Probable (상당히 확실함)', 'probable'])('두 위치의 등급 표기만 다르면 읽는다: %s', (who) => {
    const read = parseStepCReply(`{"causality":{"pairs":${pairs},"who":${j(who)}},"who":"Probable",${tail}}`);
    expect([read.aiWho, read.opinion, read.detail]).toEqual([who, OPINION, DETAIL]);
    expect(read.aiPairs).toEqual([pair('오심')]);
  });

  test('두 위치의 글이 공백만 다르면 최상위 원문을 쓴다', () => {
    const read = parseStepCReply(`{"causality":{"pairs":${pairs},"who":"Probable","detail":${j(`  ${DETAIL} `)},"opinion":${j(OPINION.replace('\n', ' '))}},${tail}}`);
    expect([read.aiWho, read.opinion, read.detail]).toEqual(['Probable', OPINION, DETAIL]);
  });

  test.each([
    ['문자열 중간에서 끊김', valid.slice(0, valid.indexOf('둘째') + 1)],
    ['pairs 배열 중간에서 끊김', `{"causality":{"pairs":[{"term":"오심","drug":"합성약 A","korItems":[${j(items(1)[0])}`],
    ['문항 배열을 닫고 쌍 배열 중간에서 끊김', `{"causality":{"pairs":[${j(pair('오심'))}`],
    ['숫자 중간에서 끊김', '{"causality":{"who":"Probable"},"opinion":"의견","count":1'],
    ['L 문항만 남고 끊김', '{"pairs":[{"term":"a","drug":"b","korItems":[{"label":"L"}'],
    ['닫는 }를 붙이면 who가 둘로 갈림', `{"causality":{"pairs":[],"who":"Possible","who":"Certain",${tail}}`],
    ['두 위치의 who가 다름', `{"causality":{"pairs":${pairs},"who":"Possible"},"who":"Probable",${tail}}`],
    ['두 위치의 pairs가 다름', `{"causality":{"pairs":${pairs}},"pairs":[${j(pair('발진'))}],${tail}}`],
    ['둘째 쌍의 여는 {가 빠짐', `{"pairs":[${j(pair('오심'))},${j(pair('발진')).slice(1)}],"who":"Probable",${tail}}`],
    ['일찍 닫힌 뒤의 who가 다름', `{"pairs":${pairs},"who":"Possible"},"who":"Probable",${tail}}`],
  ])('%s: 값을 만들어 내지 않는다', (_name, reply) => {
    const read = parseStepCReply(reply);
    expect(read.opinion).toBe('');
    expect(read.aiPairs).toEqual([]);
  });

  test('다른 단계가 쓰는 JSON 읽기는 끊긴 답을 닫아 주지 않는다', () => {
    expect(extractJsonFromReply('{"adrRows":[],"suspectRows":[]')).toBeNull();
  });
});
