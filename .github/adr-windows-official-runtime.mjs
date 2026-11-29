import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { setTimeout } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';

const [exe, modules, isolatedLocal] = process.argv.slice(2);
const { chromium } = await import(pathToFileURL(resolve(modules, 'playwright-core', 'index.mjs')));
mkdirSync(isolatedLocal, { recursive: true });
const env = { ...process.env, LOCALAPPDATA: isolatedLocal, Path: `${process.env.SystemRoot}\\system32;${process.env.SystemRoot}` };
delete env.ADR_TEST_WINDOWS_CLI;
delete env.GH_TOKEN;
const app = spawn(exe, [], { env, stdio: 'ignore' });
let browser;
try {
  const cdp = 'http://127.0.0.1:19222';
  for (let n = 0; ; n++) {
    if (app.exitCode !== null) throw new Error('Installed app exited: ' + app.exitCode);
    if (await fetch(cdp + '/json/version', { signal: AbortSignal.timeout(2000) }).then(r => r.ok).catch(() => false)) break;
    if (n >= 40) throw new Error('Installed app did not start its WebView2 debugger');
    await setTimeout(1000);
  }
  browser = await chromium.connectOverCDP(cdp);
  const context = browser.contexts()[0];
  const page = context.pages()[0] ?? await context.waitForEvent('page', { timeout: 20000 });
  await page.getByTestId('home-new-doc').waitFor({ timeout: 30000 });
  await page.evaluate(() => window.__TAURI_INTERNALS__.invoke('detect_providers_cmd', {
    config: { provider: 'auto', model: '', ollamaLocalUrl: 'http://127.0.0.1:11434', ollamaCloudUrl: 'https://ollama.com', customBaseUrl: '', maskPhiForCloud: true, enabledProviders: ['codexCli'] },
  }));
  const root = join(isolatedLocal, 'ADR Note', 'codex-runtime');
  let binary;
  let version;
  for (let n = 0; n < 360; n++) {
    if (app.exitCode !== null) throw new Error('Installed app exited during Codex download: ' + app.exitCode);
    const manifest = existsSync(root) && readdirSync(root).find(name => /^active-.+\.json$/.test(name));
    if (manifest) {
      version = JSON.parse(readFileSync(join(root, manifest), 'utf8')).version;
      binary = join(root, version, 'vendor', 'x86_64-pc-windows-msvc', 'bin', 'codex.exe');
      if (existsSync(binary)) break;
    }
    if (n % 30 === 0) console.log(`Waiting for official Codex runtime (${n}s)`);
    await setTimeout(1000);
  }
  assert(binary && existsSync(binary), 'The installed app did not install the official Codex runtime');
  const output = execFileSync(binary, ['--version'], { encoding: 'utf8', timeout: 10000 });
  assert(output.includes(version), 'Installed Codex runtime version does not match its manifest');
  console.log(`Installed app downloaded, verified and ran official Codex ${version}`);
} finally {
  await browser?.close();
  app.kill();
}
