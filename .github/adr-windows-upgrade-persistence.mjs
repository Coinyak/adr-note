import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { setTimeout } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';

const [exe, modules, phase] = process.argv.slice(2);
if (!exe || !modules || !['seed', 'verify', 'reopen'].includes(phase)) throw new Error('Expected executable, modules and seed/verify/reopen phase');
const { chromium } = await import(pathToFileURL(resolve(modules, 'playwright-core', 'index.mjs')));
const app = spawn(exe, [], { env: { ...process.env, WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: '--remote-debugging-port=19222' }, stdio: 'ignore' });
let browser;
try {
  const cdp = 'http://127.0.0.1:19222';
  for (let n = 0; ; n++) {
    if (app.exitCode !== null || app.signalCode !== null) throw new Error('Installed app exited before connecting');
    if (await fetch(cdp + '/json/version', { signal: AbortSignal.timeout(2000) }).then(r => r.ok).catch(() => false)) break;
    if (n >= 25) throw new Error('Installed app debugger did not start');
    await setTimeout(1000);
  }
  browser = await chromium.connectOverCDP(cdp);
  const context = browser.contexts()[0];
  const page = context.pages()[0] ?? await context.waitForEvent('page', { timeout: 20000 });
  page.setDefaultTimeout(15000);
  await page.getByTestId('home-new-doc').waitFor();
  await page.locator('#arrival').waitFor({ state: 'hidden', timeout: 10000 }).catch(() => {});
  if (phase === 'seed') {
    await page.getByTestId('onboarding-wizard').getByRole('button', { name: '건너뛰기', exact: true }).click();
    await page.getByTestId('home-new-doc').click();
    await page.locator('.a4-doc-title').fill('합성 업그레이드 문서');
    await page.locator('[data-asec="detail"] .a4-editor').fill('합성 업그레이드 본문입니다.');
    await page.getByTitle('저장 (Ctrl+S)').click();
    await page.getByText('저장했습니다.', { exact: true }).waitFor();
  } else {
    const settings = JSON.parse(await page.evaluate(() => window.__TAURI_INTERNALS__.invoke('read_settings_cmd')));
    assert.equal(settings.onboardingDone, true, 'Baseline onboarding setting did not survive upgrade');
    await page.locator('button.doc-card-open').filter({ hasText: '합성 업그레이드 문서' }).click();
    assert.equal(await page.locator('[data-asec="detail"] .a4-editor').innerText(), phase === 'verify' ? '합성 업그레이드 본문입니다.' : '합성 업그레이드 후 수정했습니다.');
    if (phase === 'verify') {
      await page.locator('[data-asec="detail"] .a4-editor').fill('합성 업그레이드 후 수정했습니다.');
      await page.getByTitle('저장 (Ctrl+S)').click();
      await page.getByText('저장했습니다.', { exact: true }).waitFor();
    }
  }
  const workspace = await page.evaluate(() => window.__TAURI_INTERNALS__.invoke('get_workspace_path'));
  assert.equal(resolve(workspace), resolve(process.env.HOME, 'Documents', 'ADR_Workspace'));
  assert(existsSync(join(workspace, '.adr-note', 'adr-note.sqlite')), 'SQLite database missing');
  console.log(`Synthetic baseline persistence ${phase} succeeded`);
} finally {
  await browser?.close();
  if (app.exitCode === null && app.signalCode === null) {
    const exited = once(app, 'exit');
    app.kill();
    const timer = new AbortController();
    try {
      await Promise.race([exited, setTimeout(15000, undefined, { signal: timer.signal }).then(() => { throw new Error('App did not exit'); })]);
    } finally { timer.abort(); }
  }
  for (let n = 0; n < 30; n++) {
    if (!await fetch('http://127.0.0.1:19222/json/version', { signal: AbortSignal.timeout(1000) }).then(r => r.ok).catch(() => false)) break;
    if (n === 29) throw new Error('WebView2 debugger did not stop');
    await setTimeout(1000);
  }
}
