import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { areaContext, areas, evidenceTitles, validateArea, wikiPath } from './areas.mjs';
import { contextBrief } from './context-brief.mjs';
import { guidelineBrief } from './guideline-rows.mjs';
import { reportToJobSummary } from './normalization-map.mjs';
import { scanSource, checkAgentDocs, checkRustWindowsConsole } from './quality.mjs';
import { validateVitestReport } from './vitest-report.mjs';
import { checkFileSizes } from './file-size-guard.mjs';
import { checkTauriCommands } from './tauri-commands.mjs';

function run(command, args) {
  console.log(`\n> ${command} ${args.join(' ')}`);
  const executable = process.platform === 'win32' && command === 'cargo' ? 'cargo.exe' : command;
  const result = spawnSync(executable, args, { stdio: 'inherit', shell: false });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`${command} failed (exit ${result.status ?? 'unknown'})`);
}
function nodeScript(file, args = []) { run(process.execPath, [file, ...args]); }
function staticChecks() {
  const failures = [...scanSource(), ...checkAgentDocs(), ...checkRustWindowsConsole(), ...checkTauriCommands()];
  try {
    const sizes = checkFileSizes();
    for (const warning of sizes.formattedWarnings) console.warn(warning);
    failures.push(...sizes.formattedViolations);
  } catch (error) {
    failures.push(`File size guard: ${error instanceof Error ? error.message : String(error)}`);
  }
  if (failures.length) throw new Error(`Static guardrails failed:\n${failures.join('\n')}`);
  nodeScript('node_modules/eslint/bin/eslint.js', ['src']);
  nodeScript('node_modules/typescript/bin/tsc');
}
function vitest(targets, args = []) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'adr-verify-'));
  const reportPath = path.join(directory, 'vitest.json');
  try {
    nodeScript('node_modules/vitest/vitest.mjs', [
      'run', ...args, '--reporter=default', '--reporter=json', `--outputFile.json=${reportPath}`,
    ]);
    validateVitestReport(JSON.parse(fs.readFileSync(reportPath, 'utf8')), targets);
  } finally {
    fs.rmSync(reportPath, { force: true });
    fs.rmdirSync(directory);
  }
}
function frontend() {
  reportToJobSummary();
  for (const area of Object.keys(areas)) validateArea(area);
  const version = JSON.parse(fs.readFileSync('package.json', 'utf8')).version;
  nodeScript('.github/check-release-version.mjs', [`v${version}`]);
  staticChecks();
  nodeScript('node_modules/knip/bin/knip.js', ['--no-progress']);
  nodeScript('scripts/quality-check.mjs');
  nodeScript('scripts/pr-metrics-check.mjs');
  vitest([...new Set(Object.values(areas).flatMap(area => area.tests))]);
  nodeScript('node_modules/vite/bin/vite.js', ['build']);
}
function rust() {
  const config = process.platform === 'win32'
    ? ['--config', `target.x86_64-pc-windows-msvc.runner=${JSON.stringify([process.execPath, path.resolve('scripts/windows-rust-test-runner.mjs')])}`]
    : [];
  run('cargo', ['test', ...config, '--locked', '--manifest-path', 'src-tauri/Cargo.toml']);
  run('cargo', ['clippy', '--locked', '--manifest-path', 'src-tauri/Cargo.toml', '--all-targets', '--', '-D', 'warnings']);
}
function ui() { nodeScript('node_modules/@playwright/test/cli.js', ['test']); }
const usage = 'Usage: npm run verify -- context [--full|--brief] <area> [keyword...] | quick <area> | frontend | rust | ui | all';
try {
  const [scope, area, ...extra] = process.argv.slice(2);
  if ((extra.length && scope !== 'context') || !scope || (!['quick', 'context'].includes(scope) && area)) throw new Error(usage);
  if (scope === 'help') {
    console.log(`${usage}\ncontext prints a short first screen (SHA, working tree, linked entries and tests).\ncontext --full prints the verbatim wiki rows and full test list; quick runs them.\nWith keywords, context also prints the matching official definitions from the guideline map.\nWith keywords, context ranks phrase/title/multi-keyword matches first and distinguishes related candidates.\nAreas: ${Object.keys(areas).join(', ')}`);
  } else if (scope === 'context') {
    const args = process.argv.slice(3);
    const [target, ...keywords] = args.filter(arg => arg !== '--full' && arg !== '--brief');
    if (!target) throw new Error(usage);
    const render = args.lastIndexOf('--full') > args.lastIndexOf('--brief') ? areaContext : contextBrief;
    const official = guidelineBrief(keywords);
    let brief;
    try { brief = render(target, keywords); } catch (error) {
      if (!official || !error.message.startsWith(`No ${target} row contains:`)) throw error;
      brief = error.message;
    }
    console.log([brief, official].filter(Boolean).join('\n\n'));
  } else if (scope === 'quick') {
    const selected = validateArea(area);
    console.log(`Area: ${area}\nEvidence: ${wikiPath} rows "${evidenceTitles(selected).join('", "')}"\nTests: ${selected.tests.join(', ')}`);
    staticChecks();
    vitest(selected.tests, selected.tests);
  } else if (scope === 'frontend') frontend();
  else if (scope === 'rust') rust();
  else if (scope === 'ui') ui();
  else if (scope === 'all') { frontend(); rust(); ui(); }
  else throw new Error(`Unknown scope: ${scope}. Choose context, quick, frontend, rust, ui, or all.`);
} catch (error) { console.error(error.message); process.exitCode = 1; }
