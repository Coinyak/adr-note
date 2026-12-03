import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { validateArea, checkBoundaries } from './quality.mjs';

test('quick rejects unknown, stale, and empty targets', () => {
  assert.throws(() => validateArea('unknown', {}, () => true), /unknown/i);
  assert.throws(() => validateArea('writing', { writing: { tests: ['missing.test.ts'], evidence: 'writing' } }, () => false), /missing/i);
  assert.throws(() => validateArea('writing', { writing: { tests: [], evidence: 'writing' } }, () => true), /at least one/i);
});

test('boundary checks reject runtime static and dynamic imports but permit type-only imports', () => {
  const errors = checkBoundaries('src/utils/example.ts', `import { invoke } from '@tauri-apps/api/core';\nimport('../components/View');\nimport type { T } from '../services/tauriBridge';`);
  assert.equal(errors.length, 2);
  assert.match(errors[0], /:1:/);
  assert.match(errors[1], /:2:/);
  assert.deepEqual(checkBoundaries('src/services/tauriBridge.ts', `import { invoke } from '@tauri-apps/api/core'`), []);
});

test('nonliteral dynamic imports cannot bypass the runtime boundary', () => {
  assert.match(checkBoundaries('src/utils/example.ts', 'import(target)')[0], /dynamic import.*literal/i);
});

test('area evidence identifies an existing workspace row', () => {
  const registry = { writing: { tests: ['existing.test.ts'], evidence: '없는 행' } };
  assert.throws(() => validateArea('writing', registry, () => true, '| 쓰기 원문과 첨삭본 |'), /evidence.*missing/i);
});

test('all Tauri packages are restricted to the bridge', () => {
  assert.equal(checkBoundaries('src/App.tsx', "import '@tauri-apps/custom-runtime'").length, 1);
});

test('workspace code can use services but cannot depend on the application shell', () => {
  assert.deepEqual(checkBoundaries('src/workspace/feature.ts', "import { readSettingsSafe } from '../services/tauriBridge'"), []);
  assert.match(checkBoundaries('src/workspace/feature.ts', "import '../App'")[0] ?? '', /application shell/);
  assert.match(checkBoundaries('src/workspace/feature.ts', "import('../components/RightPanel')")[0] ?? '', /application shell/);
  assert.match(checkBoundaries('src/utils/feature.ts', "import '../workspace/useCaseEvidence'")[0] ?? '', /domain runtime/i);
});

test('only the workspace may use the document storage bridge', () => {
  assert.equal(checkBoundaries('src/workspace/useCaseWorkspace.ts', "import { saveCaseSafe } from '../services/tauriBridge'").length, 0);
  assert.equal(checkBoundaries('src/App.tsx', "import { readSettingsSafe } from './services/tauriBridge'").length, 0);
  for (const source of [
    "import { saveCaseSafe as save } from './services/tauriBridge'",
    "import { deleteCaseSafe } from './services/tauriBridge.ts'",
    "export { getUnsavedCaseIds as pending } from '@/services/tauriBridge'",
    "import * as storage from './services/tauriBridge'",
    "export * from './services/tauriBridge'",
    "import('./services/tauriBridge')",
    "require('./services/tauriBridge')",
  ]) {
    assert.match(checkBoundaries('src/App.tsx', source)[0] ?? '', /document storage/i, source);
  }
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
