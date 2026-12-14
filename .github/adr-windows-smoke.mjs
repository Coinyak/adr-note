import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createServer } from 'node:http';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { setTimeout } from 'node:timers/promises';
import { startWindowsConsoleWatcher } from './windows-console-watcher.mjs';

const [exe, modules] = process.argv.slice(2);
const { chromium } = await import(pathToFileURL(resolve(modules, 'playwright-core', 'index.mjs')));
const screenshotDir = process.env.ADR_TEST_SCREENSHOT_DIR;
if (screenshotDir) mkdirSync(screenshotDir, { recursive: true });
const screenshot = async (page, name) => {
  if (screenshotDir) await page.screenshot({ path: join(screenshotDir, name) });
};
const syntheticKey = 'adr-smoke-key';
const recoveredBody = '합성 문서 본문: 저장 재시도 후에도 유지됩니다.';
const received = [];
const server = createServer(async (req, res) => {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  const body = chunks.length ? JSON.parse(Buffer.concat(chunks)) : undefined;
  received.push({ path: req.url, auth: req.headers.authorization, body });
  res.setHeader('Content-Type', 'application/json');
  if (body?.messages?.some(({ content }) => typeof content === 'string' && content.includes('지연 요청 취소 테스트'))) {
    const timer = globalThis.setTimeout(() => res.end(JSON.stringify({ choices: [{ message: { content: '늦은 응답' } }] })), 60000);
    timer.unref();
    res.on('close', () => clearTimeout(timer));
    return;
  }
  const responses = {
    '/v1/models': { data: [{ id: 'adr-openai-test' }] },
    '/v1/chat/completions': { choices: [{ message: { content: 'Windows API 응답 확인' } }] },
    '/api/tags': { models: [{ name: 'adr-ollama-test' }] },
    '/api/chat': { message: { content: 'Windows Ollama 응답 확인' } },
  };
  if (req.url === '/v1/chat/completions' && req.headers.authorization !== 'Bearer ' + syntheticKey) {
    res.statusCode = 401;
    res.end(JSON.stringify({ error: 'Test key missing' }));
    return;
  }
  if (!responses[req.url]) res.statusCode = 404;
  res.end(JSON.stringify(responses[req.url] ?? {}));
});
server.listen(0, '127.0.0.1');
await once(server, 'listening');
const baseUrl = 'http://127.0.0.1:' + server.address().port;
const port = 19222;
function requestNativeClose(child) {
  assert(Number.isInteger(child.pid), 'Installed application PID missing');
  // CloseMainWindow posts the same Windows window-close message as the title-bar X.
  execFileSync('powershell.exe', [
    '-NoProfile', '-NonInteractive', '-Command',
    `$proc = Get-Process -Id ${child.pid} -ErrorAction Stop; if (!$proc.CloseMainWindow()) { exit 1 }`,
  ], { stdio: 'ignore', windowsHide: true });
}

async function stopApp(child) {
  if (child.exitCode !== null || child.signalCode !== null) return;
  const exited = once(child, 'exit');
  child.kill();
  const timer = new AbortController();
  try {
    await Promise.race([exited, setTimeout(15000, undefined, { signal: timer.signal }).then(() => { throw new Error('App did not exit'); })]);
  } finally { timer.abort(); }
}

async function closeApp(child) {
  const exited = once(child, 'exit');
  const timer = new AbortController();
  try {
    requestNativeClose(child);
    const [code] = await Promise.race([
      exited,
      setTimeout(15000, undefined, { signal: timer.signal }).then(() => {
        throw new Error('App did not exit after the Windows close request');
      }),
    ]);
    assert.equal(code, 0, 'App exited unsuccessfully after the Windows close request');
  } finally { timer.abort(); }
}
const consoleWatcher = await startWindowsConsoleWatcher();
let watcherStopped = false;
const stopConsoleWatcher = async () => {
  if (watcherStopped) return [];
  watcherStopped = true;
  return consoleWatcher.stop();
};
let app = spawn(exe, [], {
  env: { ...process.env, WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: '--remote-debugging-port=' + port },
  stdio: 'ignore',
});
let browser;
try {
  const cdp = 'http://127.0.0.1:' + port;
  for (let attempts = 0; ; attempts++) {
    if (app.exitCode !== null) throw new Error('Installed app exited with ' + app.exitCode);
    const ready = await fetch(cdp + '/json/version', { signal: AbortSignal.timeout(2000) }).then((response) => response.ok).catch(() => false);
    if (ready) break;
    if (attempts >= 25) {
      const diagnostic = "Get-Process -Name adr-note,msedgewebview2 -ErrorAction SilentlyContinue | Select-Object Id,ProcessName,MainWindowHandle,MainWindowTitle | Format-Table -AutoSize";
      console.log(execFileSync('powershell.exe', ['-NoProfile', '-Command', diagnostic], { encoding: 'utf8', windowsHide: true }));
      throw new Error('The installed app WebView2 debugger did not respond');
    }
    await setTimeout(1000);
  }
  browser = await chromium.connectOverCDP(cdp);
  const context = browser.contexts()[0];
  const page = context.pages()[0] ?? await context.waitForEvent('page', { timeout: 20000 });
  page.setDefaultTimeout(15000);
  page.on('pageerror', (error) => console.log('WebView page error: ' + error.message));
  await page.getByTestId('home-new-doc').waitFor();
  await page.locator('#arrival').waitFor({ state: 'hidden', timeout: 10000 }).catch(() => {});
  assert.equal(await page.evaluate(() => typeof window.__TAURI_INTERNALS__?.invoke), 'function');
  console.log('Installed app loaded ADR Note in native WebView2');

  const wizard = page.getByTestId('onboarding-wizard');
  await wizard.waitFor();
  const chatgptLogin = wizard.getByRole('button', { name: 'ChatGPT 로그인', exact: true });
  await chatgptLogin.waitFor();
  await chatgptLogin.click({ timeout: 30000 });
  await page.getByText('ChatGPT 연결을 완료했습니다.', { exact: true }).waitFor();
  await wizard.getByText('ChatGPT 로그인됨 ✓', { exact: true }).waitFor();
  assert.equal(await chatgptLogin.count(), 0);
  await wizard.getByRole('button', { name: '자세한 설정' }).click();
  await page.getByRole('button', { name: 'AI · 모델', exact: true }).click();
  await page.getByRole('checkbox', { name: 'gpt-6.2-sol', exact: true }).waitFor();
  await page.getByRole('checkbox', { name: 'gpt-6.2-astra', exact: true }).waitFor();
  await screenshot(page, 'settings.png');
  await page.getByRole('checkbox', { name: 'gpt-6.2-sol', exact: true }).scrollIntoViewIfNeeded();
  await screenshot(page, 'models.png');
  console.log('ChatGPT login button and detected Codex model work with a synthetic CLI');
  await page.getByPlaceholder('사내/커스텀 Base URL', { exact: false }).fill(baseUrl + '/v1');
  const keyField = page.getByLabel('사내 API 키', { exact: true });
  await keyField.fill(syntheticKey);
  await keyField.locator('..').getByRole('button', { name: '저장', exact: true }).click();
  await page.getByText('커스텀 키 저장 완료', { exact: true }).waitFor();
  await page.getByRole('button', { name: '설정 닫기' }).click();
  await page.getByTestId('home-new-doc').click();
  if (process.env.INSTALL_SCENARIO === 'fresh') {
    await page.locator('.a4-doc-title').fill('합성 저장 확인 문서');
    await page.getByLabel('쓰기 원문').fill('합성 문서 본문: 재실행 후에도 유지됩니다.');
    await page.getByTitle('저장 (Ctrl+S)').click();
    await page.getByText('저장했습니다.', { exact: true }).waitFor();

    const workspace = await page.evaluate(() => window.__TAURI_INTERNALS__.invoke('get_workspace_path'));
    const dbPath = join(workspace, '.adr-note', 'adr-note.sqlite');
    assert(existsSync(dbPath), 'SQLite workspace missing');
    const { DatabaseSync } = await import('node:sqlite');
    // Use a real competing writer on this job's synthetic workspace.
    const locker = new DatabaseSync(dbPath, { timeout: 5000 });
    const failure = page.getByRole('alert').filter({ hasText: '저장하지 못했습니다' });
    try {
      locker.exec('BEGIN IMMEDIATE');
      await page.getByLabel('쓰기 원문').fill(recoveredBody);
      await page.getByTitle('저장 (Ctrl+S)').click();
      await failure.waitFor({ timeout: 30000 });
      requestNativeClose(app);
      const discard = failure.getByRole('button', { name: '저장하지 않고 종료', exact: true });
      await discard.click();
      const confirmDiscard = failure.getByRole('button', { name: '변경 사항 버리고 종료', exact: true });
      await confirmDiscard.waitFor();
      await failure.getByRole('button', { name: '취소', exact: true }).click();
      await confirmDiscard.waitFor({ state: 'hidden' });
      assert.equal(app.exitCode, null, 'App exited before the unsaved draft could be recovered');
      assert.equal(await page.getByLabel('쓰기 원문').innerText(), recoveredBody);
      await screenshot(page, 'document-save-failure.png');
    } finally {
      locker.close();
    }
    await failure.getByRole('button', { name: '다시 저장' }).click();
    await failure.waitFor({ state: 'hidden' });
    console.log('Installed app kept the draft open after a Windows close request and recovered it by retrying');
  }
  await page.getByRole('button', { name: '모델 선택 열기' }).click();
  const model = page.getByTestId('llm-model-popover').getByRole('button', { name: 'adr-openai-test', exact: true });
  await model.click();
  const sample = '연결 테스트입니다. Windows 응답만 알려주세요.';
  await page.locator('#chatInput').fill(sample);
  await page.getByRole('button', { name: '보내기', exact: true }).click();
  await page.getByText('Windows API 응답 확인', { exact: true }).waitFor({ timeout: 30000 });
  assert(received.some(({ path, auth, body }) =>
    path === '/v1/chat/completions' && auth === 'Bearer ' + syntheticKey &&
    body.model === 'adr-openai-test' && body.messages.some(({ content }) => content.includes(sample))
  ));
  await screenshot(page, 'chat.png');
  console.log('OpenAI-compatible UI flow saved the key, listed the model, posted the chat, and rendered the reply');
  await page.locator('#chatInput').fill('지연 요청 취소 테스트');
  await page.getByRole('button', { name: '보내기', exact: true }).click();
  const stop = page.getByRole('button', { name: '작업 중단', exact: true });
  await stop.waitFor();
  for (let n = 0; n < 100 && !received.some(({ body }) => body?.messages?.some(({ content }) => typeof content === 'string' && content.includes('지연 요청 취소 테스트'))); n++) await setTimeout(100);
  assert(received.some(({ body }) => body?.messages?.some(({ content }) => typeof content === 'string' && content.includes('지연 요청 취소 테스트'))));
  await stop.click();
  await page.getByRole('button', { name: '보내기', exact: true }).waitFor();
  assert.equal(await page.getByText('늦은 응답', { exact: true }).count(), 0);
  console.log('In-flight chat can be stopped from the installed app');


  const config = {
    provider: 'ollamaLocal',
    model: 'adr-ollama-test',
    ollamaLocalUrl: baseUrl,
    ollamaCloudUrl: 'https://ollama.com',
    customBaseUrl: baseUrl + '/v1',
    maskPhiForCloud: true,
    enabledProviders: ['ollamaLocal'],
  };
  const ollama = await page.evaluate(async (config) => {
    const invoke = window.__TAURI_INTERNALS__.invoke;
    const providers = await invoke('detect_providers_cmd', { config });
    const reply = await invoke('send_llm_chat_cmd', {
      request: { config, systemPrompt: 'Test only.', userPrompt: 'Ollama Windows test', patientNames: [], imagesBase64: [] },
    });
    return { providers, reply };
  }, config);
  assert(ollama.providers.some((provider) =>
    provider.id === 'ollamaLocal' && provider.available && provider.models.includes(config.model)
  ));
  assert.equal(ollama.reply.reply, 'Windows Ollama 응답 확인');
  assert(received.some(({ path, body }) => path === '/api/chat' && body.model === config.model));
  console.log('Ollama model discovery and native chat request succeeded');
  if (process.env.ADR_TEST_WINDOWS_CLI === '1') {
    const cli = await page.evaluate(async (baseConfig) => {
      const invoke = window.__TAURI_INTERNALS__.invoke;
      const ids = ['codexCli', 'claudeCli', 'geminiCli'];
      const providers = await invoke('detect_providers_cmd', {
        config: { ...baseConfig, enabledProviders: ids },
      });
      const chats = {};
      for (const provider of ids) {
        const config = { ...baseConfig, provider, model: '', enabledProviders: ids };
        chats[provider] = await invoke('send_llm_chat_cmd', {
          request: { config, systemPrompt: '합성 검사', userPrompt: 'Windows CLI test % ! & | "quoted"', patientNames: [], imagesBase64: [] },
        });
      }
      return { providers, chats };
    }, config);
    for (const name of ['codex', 'claude', 'gemini']) {
      const id = name + 'Cli';
      assert(cli.providers.some((provider) => provider.id === id && provider.available));
      assert.equal(cli.chats[id].reply, 'adr-' + name + '-cli-ok');
    }
    console.log('Codex, Claude and Gemini .cmd wrappers received the full Korean multiline prompt via stdin');
    const workId = 'windows-cancel-smoke';
    await page.evaluate((id) => window.__TAURI_INTERNALS__.invoke('register_llm_work_cmd', { id }), workId);
    const pendingCli = page.evaluate(async ({ baseConfig, id }) => {
      try {
        await window.__TAURI_INTERNALS__.invoke('send_llm_chat_cmd', {
          workId: id,
          request: { config: { ...baseConfig, provider: 'codexCli' }, systemPrompt: 'test', userPrompt: 'CLI cancel smoke', patientNames: [], imagesBase64: [] },
        });
        return 'unexpected success';
      } catch (error) { return String(error); }
    }, { baseConfig: config, id: workId });
    for (let n = 0; n < 100 && !existsSync(process.env.ADR_TEST_CLI_PID); n++) await setTimeout(100);
    assert(existsSync(process.env.ADR_TEST_CLI_PID), 'CLI test process did not start');
    const pid = Number(readFileSync(process.env.ADR_TEST_CLI_PID, 'utf8'));
    await page.evaluate((id) => window.__TAURI_INTERNALS__.invoke('cancel_llm_work_cmd', { id }), workId);
    assert.match(await pendingCli, /중단/);
    await page.evaluate((id) => window.__TAURI_INTERNALS__.invoke('finish_llm_work_cmd', { id }), workId);
    for (let n = 0; n < 50; n++) {
      try { process.kill(pid, 0); await setTimeout(100); } catch { break; }
      if (n === 49) assert.fail('Cancelled CLI child process is still running');
    }
    console.log('Cancelling a native request terminated the CLI process tree');

  }
  if (process.env.INSTALL_SCENARIO === 'fresh') {
    // Verify the UI-saved document and setting after a full process restart, backed by SQLite.
    const workspace = await page.evaluate(() => window.__TAURI_INTERNALS__.invoke('get_workspace_path'));
    assert(existsSync(join(workspace, '.adr-note', 'adr-note.sqlite')), 'SQLite workspace missing');
    await closeApp(app);
    await browser.close();
    browser = undefined;
    for (let n = 0; n < 30; n++) {
      const ready = await fetch(cdp + '/json/version', { signal: AbortSignal.timeout(1000) }).then(r => r.ok).catch(() => false);
      if (!ready) break;
      if (n === 29) throw new Error('WebView2 debugger did not stop after app exit');
      await setTimeout(1000);
    }
    app = spawn(exe, [], {
      env: { ...process.env, WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: '--remote-debugging-port=' + port },
      stdio: 'ignore',
    });
    for (let n = 0; ; n++) {
      if (app.exitCode !== null) throw new Error('Installed app exited after restart: ' + app.exitCode);
      const ready = await fetch(cdp + '/json/version', { signal: AbortSignal.timeout(2000) }).then(r => r.ok).catch(() => false);
      if (ready) break;
      if (n >= 25) throw new Error('WebView2 debugger did not restart');
      await setTimeout(1000);
    }
    browser = await chromium.connectOverCDP(cdp);
    const reopened = browser.contexts()[0].pages()[0] ?? await browser.contexts()[0].waitForEvent('page', { timeout: 20000 });
    reopened.setDefaultTimeout(15000);
    await reopened.getByTestId('home-new-doc').waitFor();
    await reopened.locator('#arrival').waitFor({ state: 'hidden', timeout: 10000 }).catch(() => {});
    const settings = JSON.parse(await reopened.evaluate(() => window.__TAURI_INTERNALS__.invoke('read_settings_cmd')));
    assert.equal(settings.llmConfig.customBaseUrl, baseUrl + '/v1');
    await reopened.locator('button.doc-card-open').filter({ hasText: '합성 저장 확인 문서' }).click();
    await reopened.getByLabel('쓰기 원문').waitFor();
    assert.equal(await reopened.getByLabel('쓰기 원문').innerText(), recoveredBody);
    await screenshot(reopened, 'reopened-document.png');
    console.log('Fresh installed app reopened a synthetic document and setting after restart with SQLite');
  }
  const consolePopups = await stopConsoleWatcher();
  assert.deepEqual(
    consolePopups,
    [],
    `Visible Windows console/terminal window appeared during installed-app smoke test: ${JSON.stringify(consolePopups)}`,
  );
  console.log('No visible Windows console/terminal windows appeared during app launch and CLI workflows');
} finally {
  await stopConsoleWatcher().catch(() => {});
  await browser?.close();
  await stopApp(app);
  server.close();
}
