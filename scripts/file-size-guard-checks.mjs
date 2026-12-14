import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  FILE_SIZE_POLICY,
  checkFileSizes,
  classifySourceFile,
  countPhysicalLines,
  isExcludedPath,
} from './file-size-guard.mjs';

const cli = path.join(path.dirname(fileURLToPath(import.meta.url)), 'file-size-guard.mjs');

function git(root, args) {
  try {
    return execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  } catch (error) {
    throw new Error(`${error.message}\n${error.stderr?.toString() ?? ''}${error.stdout?.toString() ?? ''}`);
  }
}

function makeRepo() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'adr-size-'));
  git(root, ['init', '-b', 'main']);
  git(root, ['config', 'user.email', 'synthetic@example.test']);
  git(root, ['config', 'user.name', 'Synthetic']);
  return root;
}

function withRepo(run) {
  const root = makeRepo();
  try {
    run(root);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

function writeLines(root, relative, lines, { crlf = false, finalNewline = true } = {}) {
  const file = path.join(root, relative);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const eol = crlf ? '\r\n' : '\n';
  const body = Array.from({ length: lines }, (_, index) => `line ${index + 1}`).join(eol);
  fs.writeFileSync(file, body + (finalNewline ? eol : ''));
}

function commit(root, message = 'synthetic') {
  git(root, ['add', '-A']);
  git(root, ['commit', '--no-gpg-sign', '--allow-empty', '-m', message]);
  return git(root, ['rev-parse', 'HEAD']);
}

function check(root, base, options = {}) {
  return checkFileSizes({ repoRoot: root, base, ...options });
}

test('physical line counts ignore CRLF and final-newline differences and treat empty files as zero', () => {
  assert.equal(countPhysicalLines(''), 0);
  assert.equal(countPhysicalLines('one'), 1);
  assert.equal(countPhysicalLines('one\n'), 1);
  assert.equal(countPhysicalLines('one\ntwo'), 2);
  assert.equal(countPhysicalLines('one\r\ntwo\r\n'), 2);
  assert.equal(countPhysicalLines('one\r\ntwo'), 2);
});

test('file classification uses path and extension, with narrow exclusions', () => {
  assert.equal(classifySourceFile('src/App.tsx').kind, 'product');
  assert.equal(classifySourceFile('src/domain/timeline.ts').kind, 'product');
  assert.equal(classifySourceFile('src/utils/chatPrompt.ts').kind, 'product');
  assert.equal(classifySourceFile('src-tauri/src/main.rs').kind, 'product');
  assert.equal(classifySourceFile('scripts/other-check.mjs').kind, 'product');
  assert.equal(classifySourceFile('.github/adr-quality-gate.mjs').kind, 'product');
  assert.equal(classifySourceFile('src/types/adr.ts').kind, 'typesCss');
  assert.equal(classifySourceFile('src/styles/app.css').kind, 'typesCss');
  assert.equal(classifySourceFile('src/__tests__/workspace.chat.test.tsx').kind, 'test');
  assert.equal(classifySourceFile('tests/browser/workspace.spec.ts').kind, 'test');
  assert.equal(classifySourceFile('tests/helpers.ts').kind, 'test');
  assert.equal(classifySourceFile('scripts/quality-check.mjs').kind, 'test');
  assert.equal(classifySourceFile('scripts/example-checks.mjs').kind, 'test');
  assert.equal(classifySourceFile('src-tauri/gen/schema.ts'), null);
  assert.equal(classifySourceFile('dist/assets/app.js'), null);
  assert.equal(classifySourceFile('docs/development-wiki/index.md'), null);
  assert.equal(isExcludedPath('node_modules/pkg/index.js')?.reason, 'installed dependency');
});

test('new files fail above the general limit and only warn at the warning line', () => withRepo((root) => {
  const base = commit(root);
  writeLines(root, 'src/new-product.ts', 599);
  assert.equal(check(root, base).violations.length, 0);

  writeLines(root, 'src/new-product.ts', 600);
  assert.equal(check(root, base).violations.length, 0);

  writeLines(root, 'src/new-product.ts', 601);
  const failed = check(root, base);
  assert.equal(failed.violations.length, 1);
  assert.equal(failed.violations[0].reason, 'new-over-limit');
  assert.equal(failed.violations[0].cap, FILE_SIZE_POLICY.product.limit);
  assert.match(failed.formattedViolations[0], /src\/new-product\.ts.*601.*600/s);

  writeLines(root, 'src/new-product.ts', 500);
  const warned = check(root, base);
  assert.equal(warned.violations.length, 0);
  assert.equal(warned.warnings.length, 1);
  assert.match(warned.formattedWarnings[0], /500줄 이상/);
}));

test('type, CSS, and test files use the 800-line limit while scripts use 600', () => withRepo((root) => {
  const base = commit(root);
  writeLines(root, 'src/types/big.ts', 800);
  writeLines(root, 'src/styles/big.css', 800);
  writeLines(root, 'src/__tests__/big.test.ts', 800);
  writeLines(root, 'scripts/big-check.mjs', 601);
  writeLines(root, '.github/big-check.mjs', 601);
  writeLines(root, 'tests/browser/big.spec.ts', 801);
  const report = check(root, base);
  assert.deepEqual(
    report.violations.map((violation) => violation.path).sort(),
    ['.github/big-check.mjs', 'scripts/big-check.mjs', 'tests/browser/big.spec.ts'],
  );
}));

test('files above the general limit keep their own base size as the cap', () => withRepo((root) => {
  writeLines(root, 'src/App.tsx', 1520);
  const base = commit(root);
  assert.equal(check(root, base).violations.length, 0);

  writeLines(root, 'src/App.tsx', 1521);
  const grown = check(root, base).violations[0];
  assert.equal(grown.reason, 'ratchet-growth');
  assert.equal(grown.cap, 1520);

  writeLines(root, 'src/App.tsx', 1450);
  assert.equal(check(root, base).violations.length, 0);

  const shrunkBase = commit(root, 'shrink');
  assert.equal(check(root, shrunkBase).violations.length, 0);
  writeLines(root, 'src/App.tsx', 1451);
  const regrown = check(root, shrunkBase).violations[0];
  assert.equal(regrown.cap, 1450);
}));

test('a file that shrinks below the general limit returns to the 600-line cap', () => withRepo((root) => {
  writeLines(root, 'src/service.ts', 580);
  const base = commit(root);
  writeLines(root, 'src/service.ts', 600);
  assert.equal(check(root, base).violations.length, 0);
  writeLines(root, 'src/service.ts', 601);
  assert.equal(check(root, base).violations[0].cap, 600);
}));

test('deletions pass and untracked sources are checked', () => withRepo((root) => {
  writeLines(root, 'src/old.ts', 700);
  const base = commit(root);
  fs.rmSync(path.join(root, 'src/old.ts'));
  assert.equal(check(root, base).violations.length, 0);

  writeLines(root, 'src/untracked.ts', 601);
  const report = check(root, base);
  assert.equal(report.violations[0].path, 'src/untracked.ts');
  assert.equal(report.violations[0].reason, 'new-over-limit');
}));

test('pure moves are allowed but may not grow', () => withRepo((root) => {
  writeLines(root, 'src/big.ts', 700);
  const base = commit(root);
  git(root, ['mv', 'src/big.ts', 'src/moved.ts']);
  assert.equal(check(root, base).violations.length, 0);

  writeLines(root, 'src/moved.ts', 701);
  const grown = check(root, base).violations[0];
  assert.equal(grown.reason, 'move-growth');
  assert.equal(grown.cap, 700);
}));

test('copies of oversized files cannot reset the ratchet, while small copies pass', () => withRepo((root) => {
  writeLines(root, 'src/big.ts', 700);
  writeLines(root, 'src/small.ts', 100);
  const base = commit(root);
  fs.copyFileSync(path.join(root, 'src/big.ts'), path.join(root, 'src/copy.ts'));
  git(root, ['add', 'src/copy.ts']);
  const copied = check(root, base).violations[0];
  assert.equal(copied.path, 'src/copy.ts');
  assert.equal(copied.reason, 'copy-limit');
  assert.match(copied.guidance, /복제/);

  git(root, ['rm', '--cached', '--quiet', 'src/copy.ts']);
  fs.rmSync(path.join(root, 'src/copy.ts'));
  fs.copyFileSync(path.join(root, 'src/small.ts'), path.join(root, 'src/copy-small.ts'));
  git(root, ['add', 'src/copy-small.ts']);
  assert.equal(check(root, base).violations.length, 0);
}));

test('an untracked pure move is recognized by identical content', () => withRepo((root) => {
  writeLines(root, 'src/big.ts', 700);
  const base = commit(root);
  fs.renameSync(path.join(root, 'src/big.ts'), path.join(root, 'src/renamed.ts'));
  assert.equal(check(root, base).violations.length, 0);
}));

test('renamed files above the general limit use the source size as the cap', () => withRepo((root) => {
  writeLines(root, 'src/big.ts', 700);
  const base = commit(root);
  fs.mkdirSync(path.join(root, 'src/types'), { recursive: true });
  git(root, ['mv', 'src/big.ts', 'src/types/moved.ts']);
  writeLines(root, 'src/types/moved.ts', 750);
  const report = check(root, base);
  assert.equal(report.violations.length, 1);
  assert.equal(report.violations[0].cap, 700);
}));

test('cumulative growth across sequential branches fails against the previous base', () => withRepo((root) => {
  writeLines(root, 'src/App.tsx', 550);
  const firstBase = commit(root);
  writeLines(root, 'src/App.tsx', 580);
  assert.equal(check(root, firstBase).violations.length, 0);
  const secondBase = commit(root, 'first PR');
  writeLines(root, 'src/App.tsx', 610);
  assert.equal(check(root, secondBase).violations[0].cap, 600);
  assert.equal(check(root, firstBase).violations[0].cap, 600);
}));

test('head mode checks a commit without relying on the working tree', () => withRepo((root) => {
  const base = commit(root);
  writeLines(root, 'src/from-head.ts', 601);
  const head = commit(root, 'large head');
  writeLines(root, 'src/from-head.ts', 100);
  const report = check(root, base, { head, mode: 'pr-head' });
  assert.equal(report.violations[0].path, 'src/from-head.ts');
  assert.equal(report.mode, 'pr-head');
}));

test('PR head mode uses the merge-base instead of later target-branch changes', () => withRepo((root) => {
  writeLines(root, 'src/App.tsx', 550);
  const branchPoint = commit(root, 'branch point');
  git(root, ['checkout', '-b', 'feature']);
  writeLines(root, 'src/App.tsx', 580);
  const head = commit(root, 'feature branch');
  git(root, ['checkout', 'main']);
  writeLines(root, 'src/App.tsx', 600);
  const mainTip = commit(root, 'main moved on');
  const report = check(root, mainTip, { head, mode: 'pr-head' });
  assert.equal(report.base, branchPoint);
  assert.equal(report.violations.length, 0);
}));

test('narrow exclusions skip generated, dependency, and build output', () => withRepo((root) => {
  const base = commit(root);
  writeLines(root, 'src-tauri/gen/schema.ts', 2000);
  writeLines(root, 'node_modules/pkg/index.js', 2000);
  writeLines(root, 'dist/assets/app.js', 2000);
  assert.equal(check(root, base).checkedFiles, 0);
  assert.equal(check(root, base).violations.length, 0);
}));

test('a missing base fails with a fetch command instead of guessing', () => withRepo((root) => {
  commit(root);
  assert.throws(
    () => check(root, 'deadbeefdeadbeefdeadbeefdeadbeefdeadbeef'),
    /git fetch origin deadbeef/,
  );
}));

test('CLI exits non-zero on violations and zero on a clean tree', () => withRepo((root) => {
  const base = commit(root);
  writeLines(root, 'src/cli.ts', 601);
  const failed = spawnSync(process.execPath, [cli, '--repo', root, '--base', base, '--mode', 'local-worktree'], { encoding: 'utf8' });
  assert.equal(failed.status, 1);
  assert.match(`${failed.stdout}${failed.stderr}`, /src\/cli\.ts/);
  assert.match(`${failed.stdout}${failed.stderr}`, /File size guard failed/);

  writeLines(root, 'src/cli.ts', 600);
  const passed = spawnSync(process.execPath, [cli, '--repo', root, '--base', base], { encoding: 'utf8' });
  assert.equal(passed.status, 0);
  assert.match(passed.stdout, /File size guard passed/);
}));
