import { isDeepStrictEqual as same } from 'node:util';

const base = '가상제제 모래';
export const target = base + ' 8mg';
export const other = base + ' 4mg';
export const term = '발진';
export const marker = '합성 근거 8mg';
export const memo = '수동 메모\n둘째 줄 | 보존';

export const cases = {
  명시: [target, [target, other]], 명시역순: [target, [other, target]],
  축약: [base, [target, other]], 역순: [base, [other, target]],
  함량충돌: [base, [other]], 함량충돌명시: [target, [other]],
};

const tables = [
  [[target, other], ['명시', '축약']],
  [[other, target], ['명시역순', '역순']],
  [[other], ['함량충돌명시', '함량충돌']],
];
const expectedCases = new Map();
for (const [drugs, names] of tables) {
  for (const [i, link] of [target, base].entries()) expectedCases.set(names[i], [link, drugs]);
}

function compareRows(stage, expected, actual, check) {
  const missing = [...expected];
  const extra = [];
  for (const row of actual) {
    const index = missing.findIndex(item => same(item, row));
    if (index < 0) extra.push(row);
    else missing.splice(index, 1);
  }
  if (missing.length || extra.length) {
    check(false, stage + ' 누락 ' + JSON.stringify(missing) + ' 추가 ' + JSON.stringify(extra));
  }
}

function expectedPairs(drugs) {
  const outside = !drugs.includes(target);
  const pairs = [[target, term, 'Possible', outside]];
  if (outside) pairs.push([other, term, '미평가', false]);
  return pairs;
}

function section(prompt, title) {
  const blocks = prompt.split('\n\n').filter(block => block.startsWith(title + '\n'));
  if (blocks.length !== 1) throw Error(title + ' 누락 또는 중복');
  return blocks[0].slice(title.length + 1);
}

function requestFields(prompt) {
  const table = JSON.parse(section(prompt, '[검증된 표]'));
  return {
    drugs: table.suspectRows.map(row => row.drug),
    terms: table.adrRows.map(row => row.term),
    links: section(prompt, '[Step A 쌍 연결]').split('\n'),
  };
}

function requestMatches(fields, [link, drugs]) {
  return same(fields, { drugs, terms: [term], links: ['- ' + term + ' ↔ ' + link] });
}

// 실패를 호출 바깥에 보존한다. 재시도가 성공해도 첫 요청의 오류는 사라지지 않는다.
export function recordRequest(row, prompt, spec) {
  if (row.requestError) throw Error(row.requestError);
  try {
    const fields = requestFields(prompt);
    if (!requestMatches(fields, spec)) throw Error('표 또는 A 연결 불일치');
    row.request = fields;
    row.prompt = prompt;
  } catch (error) {
    row.requestError = error.message;
    throw error;
  }
}

const initial = target + '의 발진은 WHO-UMC Probable로 판단한다.';
const revised = target + '의 발진은 WHO-UMC Possible로 판단한다.';
const kor = ['1. 시간적 선후관계', 'ok', 3, marker];
const naranjo = ['2. 의심약 투여 후 발생', 'ok', 2, marker];
const locked = [kor[0], 'ok', 3, memo, true];

function checkPairs(rows, stage, check, { firstWho, applied, expected } = {}) {
  const owns = p => p.drug === target && p.term === term;
  const selected = rows?.filter(owns) ?? [];
  if (!expected) check(selected.length === 1, stage + ' 대상 쌍');
  if (expected) {
    compareRows(stage, expected, (rows ?? []).map(p => [p.drug, p.term, p.who, p.표밖]), check);
  }
  if (selected.length !== 1) return;
  const [p] = selected;
  if (!expected) check(p.who === (firstWho ? 'Probable (상당히 확실함)' : 'Possible'), stage + ' WHO');
  if (!firstWho) check(p.aiFirstWho === 'Probable', stage + ' 최초 WHO');
  check(same(p.naranjo, naranjo), stage + ' 근거');
  if (!applied && !expected) {
    check(rows.length === 1 && same(p.kor, kor), stage + ' 한국형 근거');
    return;
  }
  if (applied) check(p.표밖 === false, stage + ' 표밖');
  check(same(p.kor, locked) && p.locks === 1, stage + ' 잠금 메모');
  check(p.aiWho === 'Possible' && same(p.aiKor, kor) && same(p.aiNaranjo, naranjo), stage + ' 원답');
  check(rows.every(row => owns(row) || !row.carriesEvidence), stage + ' 잘못된 소유자');
}

export function checkCopy(text, expected, check) {
  const [header, ...opinions] = (text ?? '').split('\n\n');
  const [grade, ...lines] = header.split('\n');
  const pairs = expected.map(([drug, symptom, who]) => '- ' + drug + ' — ' + symptom + (who === '미평가' ? ': 등급 미확인' : ': WHO-UMC ' + who));
  check(grade.split(' / ')[0] === 'WHO-UMC: Possible', 'KAERS 대표 등급');
  compareRows('KAERS 평가', pairs, lines.map(line => line.split(' / ')[0]), check);
  check(same(opinions, [revised]), 'KAERS 의견');
}

export function evaluatePairCondition(name, row, definitions = cases) {
  const spec = expectedCases.get(name);
  const failures = [];
  const check = (ok, stage) => { if (!ok) failures.push(stage); };
  const configured = same(definitions[name], spec);
  const requested = !row?.requestError && requestMatches(row?.request, spec);
  const validRequest = configured && requested;
  if (!configured) {
    const duplicate = Object.values(definitions).filter(value => same(value, definitions[name])).length > 1;
    failures.push('구성 누락' + (duplicate ? '·중복' : definitions[name] ? '·예상 밖 조합' : ''));
  }
  if (!requested) failures.push(row?.request ? 'Step C 요청 불일치' : 'Step C 요청 미도달');
  if (row?.error) failures.push(row.error);
  if (row?.trace && row.view) {
    const { trace, view } = row;
    check(same(view.표, spec[1]) && same(view.A, [spec[0]]), '표·A');
    checkPairs(trace.opinion?.pairs, 'C 고정 응답', check, { firstWho: true });
    check(trace.opinion?.opinion === initial && trace.opinion?.who === 'Probable (상당히 확실함)', 'C 의견');
    const recheck = trace.recheck;
    const expected = { check: '중단 후 경과 미상', who: 'Possible' };
    check(same(recheck, spec[1].length === 1 ? expected : { pairs: [{ drug: target, reaction: term, ...expected }] }), 'recheck');
    check(same(trace.opinionFix?.sentences, [{ before: initial, after: revised }]) && trace.finalOpinion === revised, 'opinionFix');
    checkPairs(trace.processed, '처리된 C', check);
    checkPairs(trace.merged, '병합', check);
    checkPairs(trace.applied, '적용 직후', check, { applied: true });
    const pairs = expectedPairs(spec[1]);
    for (const [stage, records] of [['재계산', trace.calculated], ['JSON 재열기', trace.loaded]]) {
      checkPairs(records, stage, check, { expected: pairs });
    }
    check(view.확인?.재열기동일 === true, 'JSON 왕복');
    checkCopy(view.복사문, pairs, check);
  } else check(false, '관찰 누락');
  return { name, validRequest, failures };
}

export function evaluatePairObservations(rows, definitions = cases) {
  const order = ['명시', '명시역순', '축약', '역순', '함량충돌', '함량충돌명시'];
  const results = order.map(name => evaluatePairCondition(name, rows?.[name], definitions));
  const extra = [...new Set([...Object.keys(definitions), ...Object.keys(rows ?? {})])]
    .filter(name => !expectedCases.has(name));
  const failed = results.filter(r => r.failures.length).map(r => r.name);
  return { results, failed, extra, ok: !extra.length && !failed.length };
}

export function formatPairPolicyReport({ results, failed, extra, ok }) {
  return [
    '전체 정책 ' + (ok ? '통과' : '실패') + ' · ' + (results.length - failed.length) + '/' + results.length,
    ...extra.map(name => name + ' FAIL 예상 밖 조건'),
    ...results.map(r => r.name + ' ' + (r.failures.length ? 'FAIL ' + r.failures.join(' → ') : 'PASS')),
  ].join('\n');
}
