import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { areas, validateArea, checkBoundaries } from './quality.mjs';

function run(command, args) {
  console.log(`\n> ${command} ${args.join(' ')}`);
  const result = spawnSync(command, args, { stdio: 'inherit', shell: process.platform === 'win32' && command === 'cargo' });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`${command} failed (exit ${result.status ?? 'unknown'})`);
}
function nodeScript(file, args = []) { run(process.execPath, [file, ...args]); }
function boundaries(dir = 'src') {
  const failures = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const file = path.join(dir, entry.name);
    if (entry.isDirectory()) failures.push(...boundaries(file));
    else if (/\.tsx?$/.test(entry.name) && !entry.name.endsWith('.d.ts')) failures.push(...checkBoundaries(file, fs.readFileSync(file, 'utf8')));
  }
  return failures;
}
function staticChecks() {
  const failures = boundaries();
  if (failures.length) throw new Error(`Architecture boundaries failed:\n${failures.join('\n')}`);
  nodeScript('node_modules/eslint/bin/eslint.js', ['src']);
  nodeScript('node_modules/typescript/bin/tsc');
}
function frontend() {
  for (const area of Object.keys(areas)) validateArea(area);
  const version = JSON.parse(fs.readFileSync('package.json', 'utf8')).version;
  nodeScript('.github/check-release-version.mjs', [`v${version}`]);
  staticChecks();
  nodeScript('scripts/quality-check.mjs');
  nodeScript('node_modules/vitest/vitest.mjs', ['run']);
  nodeScript('node_modules/vite/bin/vite.js', ['build']);
}
function rust() {
  run('cargo', ['test', '--locked', '--manifest-path', 'src-tauri/Cargo.toml']);
  run('cargo', ['clippy', '--locked', '--manifest-path', 'src-tauri/Cargo.toml', '--all-targets', '--', '-D', 'warnings']);
}
function ui() { nodeScript('node_modules/@playwright/test/cli.js', ['test']); }
try {
  const [scope, area, ...extra] = process.argv.slice(2);
  if (extra.length || !scope || (scope !== 'quick' && area)) throw new Error('Usage: npm run verify -- quick <area> | frontend | rust | ui | all');
  if (scope === 'help') {
    console.log(`Usage: npm run verify -- quick <area> | frontend | rust | ui | all\nAreas: ${Object.keys(areas).join(', ')}`);
  } else if (scope === 'quick') {
    const selected = validateArea(area);
    console.log(`Area: ${area}\nEvidence: docs/development-wiki/workspace.md row "${selected.evidence}"\nTests: ${selected.tests.join(', ')}`);
    staticChecks();
    nodeScript('node_modules/vitest/vitest.mjs', ['run', ...selected.tests]);
  } else if (scope === 'frontend') frontend();
  else if (scope === 'rust') rust();
  else if (scope === 'ui') ui();
  else if (scope === 'all') { frontend(); rust(); ui(); }
  else throw new Error(`Unknown scope: ${scope}. Choose quick, frontend, rust, ui, or all.`);
} catch (error) { console.error(error.message); process.exitCode = 1; }
