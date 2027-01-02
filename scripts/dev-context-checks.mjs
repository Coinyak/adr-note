import { test } from 'node:test';
import { execFileSync } from 'node:child_process';
import assert from 'node:assert/strict';
import { areaContext, areas, testPathFor } from './areas.mjs';
import { contextBrief } from './context-brief.mjs';
import { guidelineBrief, guidelineRows } from './guideline-rows.mjs';
import { withReplay } from './inspect-prompts.mjs';
import {
  cases, checkCopy, other, target, term, evaluatePairCondition, evaluatePairObservations, formatPairPolicyReport, recordRequest,
} from './pair-policy.mjs';

test('full output covers registered targets and independent entry points', () => {
  for (const [area, spec] of Object.entries(areas)) {
    const text = areaContext(area);
    const paths = text.split('# 먼저 실행할 테스트:').at(-1).split('\n').slice(1).map(line => line.slice(2).trim()).filter(Boolean);
    assert.deepEqual(new Set(paths), new Set(spec.tests));
    assert.ok(!contextBrief(area).includes('pairs-policy'));
  }
  const cli = execFileSync(process.execPath, ['scripts/verify.mjs', 'context', '--full', 'review', '잠금', '메모'], {
    windowsHide: true, encoding: 'utf8',
  });
  assert.equal(cli.trimEnd(), areaContext('review', ['잠금', '메모']).trimEnd());
  for (const [area, name] of [['review', 'pairEval'], ['clinical', 'evalChecklist'], ['privacy', 'phiGateIntegration'],
    ['privacy', 'reviewSendPreview'], ['settings', 'appUpdate'], ['review', 'stepCOpinionRecovery']]) {
    assert.ok(areas[area].tests.includes(testPathFor(name)), name);
  }
});

test('context uses linked entries, including other areas, without claiming execution', () => {
  const brief = contextBrief('review', ['잠금', '메모']);
  assert.ok(brief.includes('이 명령은 검사를 실행하지 않음'));
  assert.ok(brief.split('관련 후보')[0].includes('mergeLockedChecklistItems'));
  assert.ok(brief.includes('checklistLocksBridge.test.ts'));
  assert.ok(brief.includes('pairEval.test.ts'));
  const questions = contextBrief('review', ['확인 질문']);
  assert.ok(questions.includes('clarification.test.ts') && questions.includes('editQuestionsCard.test.tsx'));
  const privacy = contextBrief('privacy', ['마스킹']);
  assert.ok(privacy.includes('phiMask.ts') && privacy.includes('usePhiGate'));
  assert.ok(privacy.includes('phiGateIntegration.test.ts') && privacy.includes('reviewSendPreview.test.ts'));
  const pair = contextBrief('algorithm', ['pairEvals']);
  assert.ok(pair.includes('reviewReplySpans.ts') && pair.includes('pairs-policy'));
  for (const text of [privacy, contextBrief('settings', ['업데이트']), contextBrief('algorithm', ['원문과 전송 경계'])]) {
    assert.ok(!text.includes('pairs-policy'));
  }
  for (const query of [['Step C'], ['Step', 'C']]) assert.ok(contextBrief('review', query).includes('buildStepCPrompt'));
});

test('looking up a field also shows its official definition, even when no wiki row matches', () => {
  const verify = (...args) => execFileSync(process.execPath, ['scripts/verify.mjs', 'context', ...args], { windowsHide: true, encoding: 'utf8' });
  const rows = guidelineRows();
  assert.equal(new Set(rows.map(row => row.id)).size, rows.length);
  for (const row of rows) assert.equal(row.cells.length, 3, row.id);
  for (const field of ['suspectRows', 'concomRows', 'startDate', 'endDate', 'indication', 'action', 'rechallenge',
    'term', 'outcome', 'sae', 'who', 'korItems', 'naranjoItems', 'reportSplit', 'interval']) {
    assert.ok(rows.some(row => row.title.includes(field)), field);
  }
  assert.match(verify('review', '병용약'), /영역 기본 검사[^]*# 공식 기준[^]*\nD3 병용약/);
  assert.match(verify('--full', 'proofreading', 'concomRows'), /# 공식 기준[^]*\nD3 /);
  assert.match(verify('review', '해당사항'), /No review row contains[^]*\nD9 /);
  assert.match(verify('review', '병용약'), /\nD2 |더 있음:[^\n]*D2 /);
  assert.throws(() => verify('review', '없는키워드'));
  assert.throws(() => verify('없는영역', '병용약'));
  assert.ok(!verify('settings', '업데이트').includes('# 공식 기준'));
});

test('official definitions put title matches first and name the rows left out', () => {
  const rows = ['본문', '결과', '결과 단위', '다른 결과', '결과 넷'].map((title, i) => ({ id: `R${i}`, title, cells: ['결과', '', ''] }));
  const text = guidelineBrief(['결과'], rows);
  assert.match(text, /^# 공식 기준[^\n]*\n[^\n]*\nR1 결과\n/);
  assert.match(text, /더 있음: R4 결과 넷, R0 본문$/);
  assert.equal(guidelineBrief([], rows), '');
  assert.equal(guidelineBrief(['x'], rows), '');
});

test('small wiki ranks phrases, separates broken links and keeps Rust out of Vitest', () => {
  const wiki = [
    '| 빈 행 | 최초 허용하지 않는다 | 설명만 |',
    '| 단계 | Step C | 진입 Step C 요청 → [fn](../../src/f.ts) · 첫 검사 [js](../../x.test.ts), [rust](../../src-tauri/tests/a.rs) |',
    '| 다른 단계 | Step B | [없음](../../missing.ts) |',
    '| 무관 | category | 설명 |',
  ].join('\n');
  const registry = { sample: { evidence: ['빈 행', '단계', '다른 단계', '무관'], tests: ['x.test.ts'] } };
  const brief = (...words) => contextBrief('sample', words, { wiki, registry, exists: f => f !== 'missing.ts' });
  assert.ok(brief().includes('코드 링크 없음'));
  assert.ok(!brief().includes('허용'));
  assert.ok(brief('Step C').includes('직접 일치 1건'));
  const split = brief('Step', 'C');
  assert.ok(split.includes('직접 일치 2건') && split.includes('끊어진 연결: missing.ts'));
  assert.ok(split.includes('npx vitest run x.test.ts\n') && split.includes('Rust · src-tauri/tests/a.rs'));
  assert.throws(() => brief('없는키워드'));
});

test('one synthetic replay checks request, transition, attribution and copy independently', async () => {
  const { rows, views } = await withReplay(async ({ observePairs, pairViews }) => {
    const rows = await observePairs();
    return { rows, views: pairViews(rows) };
  });
  const report = evaluatePairObservations(rows);
  console.log(formatPairPolicyReport(report));
  assert.deepEqual(report.extra, []);
  assert.equal(report.results.length, 6);
  assert.ok(report.results.every(r => r.validRequest));
  assert.ok(report.ok);
  for (const name of ['명시', '명시역순']) {
    assert.deepEqual(views[name].C, ['가상제제 모래 8mg']);
    assert.equal(views[name].적용직후[0].잠금.length, 1);
    assert.deepEqual(views[name].확인, {
      표내연결: true, 대상쌍유일: true, 대상에만근거연결: true, 잠금메모유지: true, 재열기동일: true,
    });
  }

  function rejectSetup(reason, change) {
    const definitions = structuredClone(cases);
    const copy = structuredClone(rows);
    assert.deepEqual(evaluatePairObservations(copy, definitions), report);
    change(definitions, copy);
    assert.notDeepEqual(definitions, cases);
    assert.notDeepEqual(copy, rows);
    const bad = evaluatePairObservations(copy, definitions);
    assert.equal(bad.results.length, 6);
    assert.equal(bad.ok, false);
    const invalid = bad.results.filter(r => !r.validRequest);
    assert.deepEqual(invalid.map(r => r.name), reason === '구성 누락' ? ['축약', '역순', '함량충돌'] : ['역순']);
    for (const r of invalid) {
      assert.equal(r.failures[0], reason);
      assert.ok(r.failures[1].startsWith('Step C 요청'));
    }
  }
  rejectSetup('구성 누락·중복', (defs, copy) => {
    defs.역순 = defs.축약;
    copy.역순 = structuredClone(copy.축약);
  });
  rejectSetup('구성 누락', (defs, copy) => {
    for (const name of ['축약', '역순', '함량충돌']) {
      delete defs[name];
      delete copy[name];
    }
  });
  rejectSetup('구성 누락·예상 밖 조합', (defs, copy) => {
    defs.역순[1].push('추가');
    copy.역순.request.drugs.push('추가');
    copy.역순.view.표.push('추가');
  });

  const { prompt } = rows.명시;
  const blocks = prompt.split('\n\n');
  const table = blocks.find(b => b.startsWith('[검증된 표]\n'));
  assert.ok(table && rows.함량충돌명시.prompt.includes('8mg'));
  for (const bad of [
    'XXXXXXXXXXXX', blocks.filter(b => b !== table).join('\n\n'), prompt + '\n\n' + table,
    prompt.replace(table, '[검증된 표]\n{}'), prompt.replace(table, '[검증된 표]\n{'),
    prompt.replace('- 발진 ↔ 가상제제 모래 8mg', '- 발진 ↔ 다른 약'),
  ]) {
    assert.notEqual(bad, prompt);
    const row = {};
    assert.throws(() => recordRequest(row, bad, cases.명시));
    const first = row.requestError;
    assert.ok(first);
    assert.throws(() => recordRequest(row, prompt, cases.명시));
    assert.equal(row.requestError, first);
    assert.equal(row.request, undefined);
  }

  function reject(stage, change, name = '명시') {
    const copy = structuredClone(rows[name]);
    assert.deepEqual(evaluatePairCondition(name, copy).failures, []);
    change(copy);
    assert.notDeepEqual(copy, rows[name]);
    const [first] = evaluatePairCondition(name, copy).failures;
    assert.ok(first?.startsWith(stage), first);
    return first;
  }
  reject('Step C 요청', r => Object.assign(r, structuredClone(rows.명시)), '명시역순');
  reject('Step C 요청', r => delete r.request);
  reject('C 고정 응답 WHO', r => r.trace.opinion.pairs[0].who = 'Possible');
  reject('recheck', r => delete r.trace.recheck);
  reject('opinionFix', r => delete r.trace.opinionFix);
  reject('병합 대상 쌍', r => r.trace.merged[0].drug = '가상제제 모래 4mg');
  reject('적용 직후 근거', r => delete r.trace.applied[0].naranjo);
  reject('적용 직후 잠금 메모', r => r.trace.applied[0].kor.pop());
  reject('적용 직후 잠금 메모', r => r.trace.applied[0].kor[3] = '');
  reject('재계산 누락', r => delete r.trace.calculated[0].표밖);
  reject('JSON 재열기 근거', r => delete r.trace.loaded[0].naranjo);
  reject('JSON 재열기 원답', r => delete r.trace.loaded[0].aiKor);
  reject('JSON 재열기 잠금 메모', r => delete r.trace.loaded[0].kor);
  reject('JSON 재열기 누락', r => r.trace.loaded = []);
  reject('JSON 재열기 잘못된 소유자', r => {
    r.trace.loaded.find(p => !p.표밖).carriesEvidence = true;
  }, '함량충돌명시');
  for (const value of [false, undefined]) {
    reject('JSON 재열기 누락', r => r.trace.loaded.find(p => p.표밖).표밖 = value, '함량충돌명시');
  }
  for (const grade of ['Certain', '']) {
    reject('KAERS 대표 등급', r => r.view.복사문 = r.view.복사문.replace('Possible', grade));
    reject('KAERS 평가', r => r.view.복사문 = r.view.복사문.replace('UMC Possible /', 'UMC ' + grade + ' /'));
  }
  reject('KAERS 의견', r => r.view.복사문 = r.view.복사문.replace('Possible로', 'Certain로'));
  const conflict = '함량충돌명시';
  function editLines(row, edit) {
    const [header, opinion] = row.view.복사문.split('\n\n');
    const [grade, ...lines] = header.split('\n');
    const four = lines.find(line => line.includes(other));
    const eight = lines.find(line => line.includes(target));
    assert.ok(four && eight);
    row.view.복사문 = [grade, ...edit(four, eight), '', opinion].join('\n');
  }
  const omit = r => editLines(r, (_, eight) => [eight]);
  assert.ok(reject('KAERS 평가 누락', omit, conflict).includes(other));
  reject('재계산 누락', r => {
    omit(r);
    for (const key of ['calculated', 'loaded']) {
      const pairs = r.trace[key];
      r.trace[key] = pairs.filter(p => p.drug !== other);
      assert.equal(r.trace[key].length, pairs.length - 1);
    }
  }, conflict);
  reject('JSON 재열기 누락', r => r.trace.loaded.find(p => p.drug === other).표밖 = true, conflict);
  reject('재계산 누락', r => r.trace.calculated.find(p => p.drug === other).who = 'Possible', conflict);
  for (const edit of [
    (a, b) => [a.replace('4mg', '40mg'), b],
    (a, b) => [a, b, a.replace(other, '다른 약')],
    (a, b) => [a, b, a],
    (a, b) => [a, b, '?'],
  ]) reject('KAERS 평가 누락', r => editLines(r, edit), conflict);

  const reversed = structuredClone(rows[conflict]);
  const lines = reversed.view.복사문.split('\n');
  [lines[1], lines[2]] = [lines[2], lines[1]];
  reversed.view.복사문 = lines.join('\n');
  assert.notEqual(reversed.view.복사문, views[conflict].복사문);
  for (const pairs of [reversed.trace.calculated, reversed.trace.loaded]) pairs.reverse();
  assert.notDeepEqual(reversed, rows[conflict]);
  assert.deepEqual(evaluatePairCondition(conflict, reversed).failures, []);

  const equalGrades = [other, target].map(drug => [drug, term, 'Possible']);
  function copyFailures(row) {
    const failures = [];
    checkCopy(row.view.복사문, equalGrades, (ok, message) => { if (!ok) failures.push(message); });
    return failures;
  }
  const control = structuredClone(rows[conflict]);
  editLines(control, (a, b) => [a.replace('등급 미확인', 'WHO-UMC Possible'), b]);
  assert.notEqual(control.view.복사문, views[conflict].복사문);
  assert.deepEqual(copyFailures(control), []);
  const duplicate = structuredClone(control);
  editLines(duplicate, (a) => [a, a]);
  assert.notDeepEqual(duplicate, control);
  assert.ok(copyFailures(duplicate)[0].startsWith('KAERS 평가 누락'));
  for (const name of report.results.filter(r => !r.failures.length).map(r => r.name)) {
    const copy = structuredClone(rows);
    assert.ok(copy[name].trace.loaded.length);
    delete copy[name].trace.loaded;
    assert.deepEqual(evaluatePairObservations(copy).failed.sort(), [...report.failed, name].sort());
  }
});
