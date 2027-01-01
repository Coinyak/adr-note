import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { areaContext, areas, testPathFor, unmappedRows, validateArea, wikiPath, wikiRows, workspaceTestTargets } from './areas.mjs';
import { checkBoundaries, checkTimers, checkComments, checkAgentDocs, checkClaudeMd, checkSkillLinks, checkSkillSync, checkRustWindowsConsole } from './quality.mjs';
import { CONSOLE_WINDOW_CLASSES, parseWatcherLine } from '../.github/windows-console-watcher.mjs';
import './file-size-guard-checks.mjs';
import './tauri-commands-checks.mjs';
import './dev-context-checks.mjs';

test('algorithm context finds both ends of a pair and its tests', () => {
  const { tests } = validateArea('algorithm');
  const result = areaContext('algorithm', ['pairEvals']).split('# 키워드')[0];
  assert.ok(result.includes('reviewReplySpans.ts') && result.includes('pairEvaluation.ts'));
  assert.ok(tests.includes(testPathFor('pairEval')));
});

test('quick rejects unknown, stale, and empty targets', () => {
  assert.throws(() => validateArea('unknown', {}, () => true), /unknown/i);
  assert.throws(() => validateArea('writing', { writing: { tests: ['missing.test.ts'], evidence: 'writing' } }, () => false), /missing/i);
  assert.throws(() => validateArea('writing', { writing: { tests: [], evidence: 'writing' } }, () => true), /at least one/i);
});

test('quick privacy keeps the actual-recipient gate and fallback targets', () => {
  for (const name of ['phiGate', 'phiGateIntegration', 'llmFallback']) {
    assert.ok(
      areas.privacy.tests.some((file) => file.endsWith(`/${name}.test.ts`)),
      `privacy is missing ${name}`,
    );
  }
});

test('quick chat keeps the MedDRA typo-tie tests', () => {
  assert.ok(
    areas.chat.tests.some((file) => file.endsWith('/meddraLookup.test.ts')),
    'chat is missing meddraLookup',
  );
});

test('review and clinical both surface 평가 문항 잠금 and run core ownership/legacy tests', () => {
  for (const areaName of ['review', 'clinical']) {
    assert.ok(
      areas[areaName].evidence.includes('평가 문항 잠금'),
      `${areaName} is missing 평가 문항 잠금 evidence row`,
    );
  }
  assert.match(areaContext('review', ['잠금']), /\| 평가 문항 잠금 \|/);
  const coreOwnershipTests = [
    ['checklistLocksBridge', '.ts'],
    ['pairRepresentativeLockIsolation', '.tsx'],
    ['evalChecklistEditResetIsolation', '.tsx'],
    ['evalOwnershipAndSeverityIsolation', '.tsx'],
    ['evalSeverityAndResetIsolation', '.tsx'],
    ['incompleteScaleDisplay', '.ts'],
    ['evalOwnershipIntegrityMatrix', '.tsx'],
  ];
  for (const [name, ext] of coreOwnershipTests) {
    const file = testPathFor(name);
    assert.equal(file, `src/__tests__/${name}.test${ext}`, `${name} resolved to wrong extension`);
    assert.ok(fs.existsSync(file), `${file} is missing`);
    for (const areaName of ['review', 'clinical']) {
      assert.ok(areas[areaName].tests.includes(file), `${areaName} is missing ${file}`);
    }
  }
});

test('quick registry keeps the case-search target in persistence', () => {
  assert.ok(
    areas.persistence.tests.some((file) => file.endsWith('/caseSearch.test.ts')),
    'persistence is missing caseSearch',
  );
});

test('split workspace targets resolve to tsx files and stay in the quick registry', () => {
  const registered = new Set(Object.values(areas).flatMap(area => area.tests));
  for (const target of workspaceTestTargets) {
    const file = testPathFor(target);
    assert.equal(file, `src/__tests__/${target}.test.tsx`);
    assert.ok(registered.has(file), `${target} is missing from the quick registry`);
    assert.ok(fs.existsSync(file), `${file} is missing`);
  }
});

test('non-tsx quick targets keep the .ts extension', () => {
  assert.equal(testPathFor('phiMask'), 'src/__tests__/phiMask.test.ts');

});

test('document storage stays behind the workspace save module', () => {
  assert.match(
    checkBoundaries('src/App.tsx', "import { saveCaseSafe } from './services/tauri/save'")[0] ?? '',
    /document storage/i,
  );
  assert.deepEqual(
    checkBoundaries('src/workspace/useCaseWorkspace.ts', "import { saveCaseSafe } from '../services/tauri/save'"),
    [],
  );
  assert.deepEqual(
    checkBoundaries('src/services/tauri/save.ts', "import { invoke } from '@tauri-apps/api/core'"),
    [],
  );
});

test('boundary checks reject runtime static and dynamic imports but permit type-only imports', () => {
  const errors = checkBoundaries('src/utils/example.ts', `import { invoke } from '@tauri-apps/api/core';\nimport('../components/View');\nimport type { T } from '../services/tauri/ai';`);
  assert.equal(errors.length, 2);
  assert.match(errors[0], /:1:/);
  assert.match(errors[1], /:2:/);
  assert.deepEqual(checkBoundaries('src/services/tauri/ai.ts', `import { invoke } from '@tauri-apps/api/core'`), []);
});

test('nonliteral dynamic imports cannot bypass the runtime boundary', () => {
  assert.match(checkBoundaries('src/utils/example.ts', 'import(target)')[0], /dynamic import.*literal/i);
});

test('area evidence identifies an existing workspace row', () => {
  const registry = { writing: { tests: ['existing.test.ts'], evidence: '없는 행' } };
  assert.throws(() => validateArea('writing', registry, () => true, '| 쓰기 원문과 첨삭본 |'), /evidence.*missing/i);
});

test('area evidence accepts several rows and names every missing one', () => {
  const wiki = '| 영역 | 유지할 동작 |\n| --- | --- |\n| 쓰기 원문 | 가 |\n| 본문 메모 | 나 |';
  const registry = (evidence) => ({ writing: { tests: ['existing.test.ts'], evidence } });
  const validate = (evidence) => validateArea('writing', registry(evidence), () => true, wiki);
  assert.ok(validate(['쓰기 원문', '본문 메모']));
  assert.ok(validate('쓰기 원문'));
  assert.throws(() => validate(['쓰기 원문', '없는 행', '사라진 행']), /missing.*없는 행, 사라진 행/i);
  assert.throws(() => validate([]), /missing.*empty/i);
  // 머리글이나 다른 행의 본문에 같은 글자가 있어도 행으로 보지 않는다.
  assert.throws(() => validate(['영역']), /missing/i);
  assert.throws(() => validate(['가']), /missing/i);
});

test('context prints only the linked rows verbatim, then the tests to run', () => {
  const rows = ['| 쓰기 원문 | `질문 \\| 실행` 유지 | 코드 |', '| 본문 메모 | 나 | 코드 |', '| 채팅 | 다 | 코드 |'];
  const wiki = ['# 제목', '', '| 영역 | 유지할 동작 | 코드 |', '| --- | --- | --- |', ...rows, '', '표 밖 문단'].join('\r\n');
  const registry = { writing: { evidence: ['본문 메모', '쓰기 원문'], tests: ['a.test.ts', 'b.test.ts'] } };
  const output = areaContext('writing', [], registry, () => true, wiki);
  assert.ok(output.indexOf(rows[1]) < output.indexOf(rows[0]));
  assert.ok(output.endsWith('npm run verify -- quick writing\n- a.test.ts\n- b.test.ts'));
  assert.doesNotMatch(output, /채팅|표 밖 문단|유지할 동작 \| 코드/);
  assert.throws(() => areaContext('unknown', [], registry, () => true, wiki), /unknown area.*writing/i);
});

test('context keywords narrow the rows but still name every row left out', () => {
  const rows = ['| 쓰기 원문 | KAERS 유지 | 코드 |', '| 본문 메모 | 나 | 코드 |', '| 채팅 기록 | 다 | 코드 |'];
  const registry = { writing: { evidence: ['쓰기 원문', '본문 메모', '채팅 기록'], tests: ['a.test.ts'] } };
  const context = (...keywords) => areaContext('writing', keywords, registry, () => true, rows.join('\n'));
  const narrowed = context('kaers');
  assert.ok(narrowed.includes(rows[0]));
  assert.ok(!narrowed.includes(rows[1]) && !narrowed.includes(rows[2]));
  assert.match(narrowed, /행 2개 \(전체 3개\).*\n- 본문 메모\n- 채팅 기록\n/);
  assert.ok(narrowed.endsWith('npm run verify -- quick writing\n- a.test.ts'));
  const either = context('KAERS', '채팅 기록');
  assert.ok(either.includes(rows[0]) && either.includes(rows[2]) && !either.includes(rows[1]));
  assert.equal(context(' '), context());
  assert.doesNotMatch(context(), /제목만 표시/);
  assert.throws(() => context('없는 말'), /no writing row contains: 없는 말.*\n- 쓰기 원문\n- 본문 메모\n- 채팅 기록/i);
});

test('every workspace row is well formed and reachable from an area', () => {
  const wiki = fs.readFileSync(wikiPath, 'utf8');
  const lines = wiki.split(/\r?\n/).filter((line) => line.startsWith('|'));
  const broken = lines.filter((line) => line.match(/(?<!\\)\|/g).length !== 4).map((line) => line.slice(0, 40));
  assert.deepEqual(broken, [], 'escape | inside code as \\|');
  assert.equal(wikiRows(wiki).size, lines.filter((line) => !/^\| (?:---|영역 \|)/.test(line)).length, 'row titles must be unique');
  assert.deepEqual(unmappedRows(), [], 'link new rows in scripts/areas.mjs');
  assert.deepEqual(unmappedRows({ writing: { evidence: '가' } }, '| 가 | 1 |\n| 나 | 2 |'), ['나']);
});

test('all Tauri packages are restricted to the bridge', () => {
  assert.equal(checkBoundaries('src/App.tsx', "import '@tauri-apps/custom-runtime'").length, 1);
});

test('domain modules reject React and Tauri back-references', () => {
  assert.match(checkBoundaries('src/domain/eval.ts', "import React from 'react'")[0] ?? '', /free of React/i);
  assert.match(checkBoundaries('src/domain/eval.ts', "import { invoke } from '@tauri-apps/api/core'")[0] ?? '', /Tauri runtime imports/i);
  assert.match(checkBoundaries('src/domain/eval.ts', "import { RightPanel } from '../components/RightPanel'")[0] ?? '', /UI, workspace or services/i);
  assert.deepEqual(checkBoundaries('src/domain/eval.ts', "import { comparePartialDates } from '../utils/dateValidation'"), []);
});

test('workspace code can use services but cannot depend on the application shell', () => {
  assert.deepEqual(checkBoundaries('src/workspace/feature.ts', "import { readSettingsSafe } from '../services/tauri/settings'"), []);
  assert.match(checkBoundaries('src/workspace/feature.ts', "import '../App'")[0] ?? '', /application shell/);
  assert.match(checkBoundaries('src/workspace/feature.ts', "import('../components/RightPanel')")[0] ?? '', /application shell/);
  assert.match(checkBoundaries('src/utils/feature.ts', "import '../workspace/useCaseEvidence'")[0] ?? '', /domain runtime/i);
});

test('generic Tauri invoke cannot bypass the document save boundary', () => {
  const rejected = [
    checkBoundaries('src/App.tsx', "import { tauriInvoke } from './services/tauri/core'"),
    checkBoundaries('src/App.tsx', "import * as core from './services/tauri/core';\ncore.tauriInvoke('save_case_cmd', {})"),
    checkBoundaries('src/components/View.tsx', "import { tauriInvoke as call } from '../services/tauri/core';\ncall('delete_case_cmd', { id: 'x' })"),
    checkBoundaries('src/services/tauri/ai.ts', "import { tauriInvoke } from './core';\ntauriInvoke('load_cases_cmd')"),
    checkBoundaries('src/services/tauri/core.ts', "export { tauriInvoke as invokeRaw } from './core'"),
    checkBoundaries('src/services/tauri/core.ts', "export * from './core'"),
    checkBoundaries('src/services/tauri/ai.ts', "export * as core from './core'"),
    checkBoundaries('src/components/View.tsx', "const core = await import('../services/tauri/core');\ncore.tauriInvoke('save_case_cmd', {})"),
    checkBoundaries('src/services/tauri/ai.ts', "import { tauriInvoke } from './core';\nconst call = tauriInvoke;\ncall('save_case_cmd', {})"),
    checkBoundaries('src/services/tauri/ai.ts', "import { tauriInvoke } from './core';\nconst CMD = 'save_case_cmd';\ntauriInvoke(CMD, {})"),
  ];
  for (const errors of rejected) {
    assert.match(errors.join('\n'), /tauriInvoke|Document commands/i);
  }
  assert.deepEqual(
    checkBoundaries('src/services/tauri/save.ts', "import { tauriInvoke } from './core';\ntauriInvoke('save_case_cmd', {})"),
    [],
  );
  assert.deepEqual(
    checkBoundaries('src/services/tauri/save.ts', "import { tauriInvoke } from './core';\nconst call = tauriInvoke;\ncall('save_case_cmd', {})"),
    [],
  );
  assert.deepEqual(
    checkBoundaries('src/services/tauri/save.ts', "import { tauriInvoke } from './core';\nconst CMD = 'save_case_cmd';\ntauriInvoke(CMD, {})"),
    [],
  );
  // Type-only re-exports and default imports are valid and must not throw.
  assert.deepEqual(
    checkBoundaries('src/App.tsx', "export { type tauriInvoke } from './services/tauri/core'"),
    [],
  );
  assert.deepEqual(
    checkBoundaries('src/App.tsx', "import core from './services/tauri/core'"),
    [],
  );
  assert.deepEqual(
    checkBoundaries('src/App.tsx', "import { isTauriEnv } from './services/tauri/core'"),
    [],
  );
  assert.deepEqual(
    checkBoundaries('src/App.tsx', "import type { tauriInvoke } from './services/tauri/core'"),
    [],
  );
});

test('only the workspace may use the document storage bridge', () => {
  assert.equal(checkBoundaries('src/workspace/useCaseWorkspace.ts', "import { saveCaseSafe } from '../services/tauri/save'").length, 0);
  assert.equal(checkBoundaries('src/App.tsx', "import { readSettingsSafe } from './services/tauri/settings'").length, 0);
  for (const source of [
    "import { saveCaseSafe as save } from './services/tauri/save'",
    "import { deleteCaseSafe } from './services/tauri/save.ts'",
    "export { getUnsavedCaseIds as pending } from '@/services/tauri/save'",
    "import * as storage from './services/tauri/save'",
    "export * from './services/tauri/save'",
    "import('./services/tauri/save')",
    "require('./services/tauri/save')",
  ]) {
    assert.match(checkBoundaries('src/App.tsx', source)[0] ?? '', /document storage/i, source);
  }
});

test('CLAUDE.md must be only the AGENTS import pointer', () => {
  assert.deepEqual(checkClaudeMd('@AGENTS.md\n'), []);
  assert.match(checkClaudeMd('').join('\n'), /only.*@AGENTS\.md/i);
  assert.match(checkClaudeMd('# Duplicated rules\n@AGENTS.md').join('\n'), /only.*@AGENTS\.md/i);
  assert.match(checkClaudeMd('@AGENTS.md\nuse npm run verify').join('\n'), /only.*@AGENTS\.md/i);
});

test('AGENTS.md links every project skill so all agents share one list', () => {
  assert.deepEqual(checkAgentDocs(), []);
  const linked = '[adr-sample](.agents/skills/adr-sample/SKILL.md)';
  assert.deepEqual(checkSkillLinks(linked, ['adr-sample/SKILL.md']), []);
  assert.match(checkSkillLinks(linked, ['adr-sample/SKILL.md', 'adr-new/SKILL.md']).join('\n'), /must link \.agents\/skills\/adr-new\/SKILL\.md/);
});

test('skill sync rejects missing, extra, drifted, and malformed skill copies', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'adr-skills-'));
  const write = (relative, content) => {
    const file = path.join(root, relative);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, content);
  };
  const valid = '---\nname: adr-sample\ndescription: Sample skill.\n---\n\n# Sample\n';
  try {
    write('.agents/skills/adr-sample/SKILL.md', valid);
    write('.claude/skills/adr-sample/SKILL.md', valid);
    assert.deepEqual(checkSkillSync(root), []);

    write('.claude/skills/adr-sample/SKILL.md', `${valid}drift\n`);
    assert.match(checkSkillSync(root).join('\n'), /differs/i);

    write('.claude/skills/adr-sample/SKILL.md', valid);
    write('.claude/skills/adr-extra/SKILL.md', valid.replaceAll('adr-sample', 'adr-extra'));
    assert.match(checkSkillSync(root).join('\n'), /\.agents\/skills\/adr-extra\/SKILL\.md is missing/i);
    fs.rmSync(path.join(root, '.claude', 'skills', 'adr-extra'), { recursive: true, force: true });

    write('.agents/skills/adr-sample/SKILL.md', '---\nname: wrong\n---\n');
    const malformed = checkSkillSync(root).join('\n');
    assert.match(malformed, /must match its skill directory/i);
    assert.match(malformed, /missing description/i);

    const emptyDescription = '---\nname: adr-sample\ndescription:\nmetadata: sample\n---\n';
    write('.agents/skills/adr-sample/SKILL.md', emptyDescription);
    write('.claude/skills/adr-sample/SKILL.md', emptyDescription);
    assert.match(checkSkillSync(root).join('\n'), /missing description/i);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('skill sync requires a real SKILL.md even when auxiliary files match', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'adr-skills-aux-'));
  try {
    for (const base of ['.agents/skills/empty', '.claude/skills/empty']) {
      fs.mkdirSync(path.join(root, base), { recursive: true });
      fs.writeFileSync(path.join(root, base, 'notes.md'), 'same');
    }
    assert.match(checkSkillSync(root).join('\n'), /no SKILL\.md files/i);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('timer guard blocks direct scheduling and enforces the per-file ratchet', () => {
  assert.match(checkTimers('src/components/Example.tsx', 'setTimeout(() => {}, 1);')[0], /Direct setTimeout.*state or event-driven.*delay\(\)/);
  assert.match(checkTimers('src/components/Example.tsx', 'window.requestAnimationFrame(() => {});')[0], /requestAnimationFrame/);
  assert.match(checkTimers('src/components/Example.tsx', 'globalThis.setInterval(() => {}, 1);')[0], /setInterval/);
  assert.match(checkTimers('src/services/Example.ts', 'self.setTimeout(() => {}, 1);')[0], /setTimeout/);
  assert.match(checkTimers('src/utils/other.ts', 'setTimeout(() => {}, 1);')[0], /Direct setTimeout/);
  for (const file of [
    'src/utils/timing.ts',
    'src/utils/medicalSources.ts',
    'src/workspace/useCaseWorkspace.ts',
    'src/workspace/useAppSettings.ts',
    'src/workspace/useTransientValue.ts',
    'src/workspace/useElapsedSeconds.ts',
    'src/workspace/useAnimationFrame.ts',
    'src/workspace/useA4DetailCommit.ts',
  ]) {
    assert.deepEqual(checkTimers(file, 'setTimeout(() => {}, 1);'), [], file);
  }
  assert.deepEqual(checkTimers('src/__tests__/timer.test.ts', 'setTimeout(() => {}, 1);'), []);
  const twoFrames = 'requestAnimationFrame(() => {});\nrequestAnimationFrame(() => {});';
  assert.deepEqual(checkTimers('src/components/A4WritingNotes.tsx', twoFrames), []);
  assert.match(checkTimers('src/components/A4WritingNotes.tsx', `${twoFrames}\nrequestAnimationFrame(() => {});`)[0], /exceeds.*ratchet/i);
  assert.match(checkTimers('src/components/A4WritingNotes.tsx', 'requestAnimationFrame(() => {});')[0], /lowered from 2 to 1/i);
});

test('comment guard rejects excuse and what-comments but allows JSDoc, directives, and licenses', () => {
  assert.match(checkComments('src/utils/example.ts', '// TODO: handle this later\nconst x = 1;')[0], /excuse comment/i);
  assert.match(checkComments('src/utils/example.ts', '// return value\nreturn value;')[0], /commented-out code/i);
  assert.match(checkComments('src/utils/example.ts', '// const hidden = true;\nconst x = 1;')[0], /commented-out code/i);
  assert.deepEqual(checkComments('src/utils/example.ts', '/** Public API docs. */\nexport const x = 1;'), []);
  assert.deepEqual(checkComments('src/utils/example.ts', '// eslint-disable-next-line no-console\nconsole.log(1);'), []);
  assert.deepEqual(checkComments('src/utils/example.ts', '/// <reference types="vite/client" />'), []);
  assert.deepEqual(checkComments('src/utils/example.ts', '// Copyright 2026 ADR Note\nconst x = 1;'), []);
  assert.deepEqual(checkComments('src/utils/example.ts', '// Units & strengths\nconst UNITS = [];'), []);
  assert.match(checkComments('src/utils/example.ts', 'const x = `${1}`;\n// TODO: after template')[0], /excuse comment/i);
  assert.deepEqual(checkComments('src/utils/example.ts', 'const x = `${1}// TODO: literal text`;'), []);
  assert.deepEqual(checkComments('src/utils/example.ts', 'const x = `// TODO: literal text`;'), []);
  assert.match(checkComments('src/utils/example.ts', 'function f() { // TODO: inside empty block\n}')[0], /excuse comment/i);
  assert.deepEqual(checkComments('src/__tests__/example.test.ts', '// TODO: fixture'), []);
});

test('Vitest reports must contain a runnable test for every selected file', async () => {
  const { validateVitestReport } = await import('./vitest-report.mjs');
  const root = path.resolve('test-fixtures', 'adr-verify');
  const report = { testResults: [
    { name: path.join(root, 'src', 'one.test.ts'), assertionResults: [{ status: 'passed' }] },
    { name: path.join(root, 'src', 'two.test.ts'), assertionResults: [{ status: 'pending' }] },
  ] };
  assert.throws(() => validateVitestReport(report, ['src/two.test.ts'], root), /no runnable tests/i);
  assert.throws(() => validateVitestReport(report, ['src/missing.test.ts'], root), /missing.*report/i);
  assert.doesNotThrow(() => validateVitestReport(report, ['src/one.test.ts'], root));
});

test('Rust Windows no-console guardrail passes on repo and blocks console popup regressions', () => {
  assert.deepEqual(checkRustWindowsConsole(), []);

  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'adr-rust-console-'));
  const write = (relative, content) => {
    const file = path.join(root, relative);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, content);
  };
  const validMain = '#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]\nfn main() {}\n';
  const validBg = [
    'pub(crate) fn command(program: &str) -> tokio::process::Command {',
    '    let mut command = tokio::process::Command::new(program);',
    '    command.creation_flags(windows_sys::Win32::System::Threading::CREATE_NO_WINDOW);',
    '    command.stdin(std::process::Stdio::null()).stdout(std::process::Stdio::piped()).stderr(std::process::Stdio::piped());',
    '    command',
    '}',
    'pub(crate) fn wrap_job(command: tokio::process::Command) {',
    '    let mut wrapped = CommandWrap::from(command);',
    '    wrapped.wrap(CreationFlags(windows_sys::Win32::System::Threading::CREATE_NO_WINDOW));',
    '}',
    '#[cfg(test)] mod tests {}',
  ].join('\n');

  try {
    write('src-tauri/src/main.rs', validMain);
    write('src-tauri/src/background_process.rs', validBg);
    write(
      'src-tauri/src/worker.rs',
      '// Command::new("allowed inside comment")\n/* Stdio::inherit() */\npub fn ok() { let _ = r#"Stdio::inherit()"#; let _ = br#"Example: "Stdio::inherit()""#; }\n',
    );
    assert.deepEqual(checkRustWindowsConsole(root), []);

    write('src-tauri/src/main.rs', 'fn main() {}\n');
    assert.match(checkRustWindowsConsole(root).join('\n'), /windows_subsystem/i);

    write('src-tauri/src/main.rs', validMain);
    write('src-tauri/src/background_process.rs', [
      'pub(crate) fn command(program: &str) -> tokio::process::Command {',
      '    let mut command = tokio::process::Command::new(program);',
      '    command.creation_flags(windows_sys::Win32::System::Threading::CREATE_NO_WINDOW);',
      '    command',
      '}',
      'pub(crate) fn wrap_job(command: tokio::process::Command) {',
      '    let mut wrapped = CommandWrap::from(command);',
      '    wrapped.wrap(CreationFlags(windows_sys::Win32::System::Threading::CREATE_NO_WINDOW));',
      '}',
      'pub(crate) async fn output(mut command: tokio::process::Command) {',
      '    command.stdin(std::process::Stdio::null()).stdout(std::process::Stdio::piped()).stderr(std::process::Stdio::piped());',
      '}',
    ].join('\n'));
    assert.match(checkRustWindowsConsole(root).join('\n'), /command\(\) must set explicit default Stdio::null/i);

    write('src-tauri/src/background_process.rs', 'pub(crate) fn command() {}\n');
    const bgErrors = checkRustWindowsConsole(root).join('\n');
    assert.match(bgErrors, /CREATE_NO_WINDOW/);
    assert.match(bgErrors, /Stdio::null/);
    assert.match(bgErrors, /CreationFlags/);

    write('src-tauri/src/background_process.rs', validBg);
    write('src-tauri/src/worker.rs', [
      'fn a() { Command::new("cmd"); }',
      'fn b() { std::process::Command::new("cmd"); }',
      'fn c(x: tokio::process::Command) { CommandWrap::from(x); }',
      'fn d(x: &mut tokio::process::Command) { x.creation_flags(0); }',
      'fn e(x: &mut tokio::process::Command) { x.stdin(std::process::Stdio::inherit()); }',
      'const F: u32 = CREATE_NEW_CONSOLE;',
      'const G: u32 = DETACHED_PROCESS;',
      'fn h(x: &mut tokio::process::Command) { let _ = br#"Example: "ok""#; x.stdin(std::process::Stdio::inherit()); }',
    ].join('\n'));
    const workerErrors = checkRustWindowsConsole(root);
    assert.equal(workerErrors.length, 8, workerErrors.join('\n'));
    assert.match(workerErrors[0], /worker\.rs:1:/);
    assert.match(workerErrors[7], /worker\.rs:8:/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('Windows console watcher line parser recognizes console popup events and ignores noise', () => {
  assert.ok(CONSOLE_WINDOW_CLASSES.has('ConsoleWindowClass'));
  assert.ok(CONSOLE_WINDOW_CLASSES.has('CASCADIA_HOSTING_WINDOW_CLASS'));
  assert.ok(CONSOLE_WINDOW_CLASSES.has('VirtualConsoleClass'));

  assert.equal(parseWatcherLine('READY'), null);
  assert.equal(parseWatcherLine('POPUP:{not-json'), null);
  assert.deepEqual(
    parseWatcherLine('POPUP:{"hwnd":123,"className":"CASCADIA_HOSTING_WINDOW_CLASS","pid":42,"processName":"WindowsTerminal","title":"agy.exe"}'),
    {
      hwnd: 123,
      className: 'CASCADIA_HOSTING_WINDOW_CLASS',
      pid: 42,
      processName: 'WindowsTerminal',
      title: 'agy.exe',
    },
  );
});
