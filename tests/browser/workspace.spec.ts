import { expect, test, type Page, type Locator } from '@playwright/test';

const original = '합성 사례: 가상약 A 투여 후 약물 보류. 추적보고 확인.';
const corrected = original.replace('추적보고', '추적 보고');

// Intercept only the web fallback at the Tauri bridge; never call an AI or clinical service.
async function prepare(page: Page) {
  const unexpected: string[] = [];
  await page.route('**/*', async route => {
    const url = new URL(route.request().url());
    // The app references this public font; provide an empty local stylesheet offline.
    if (url.href === 'https://cdn.jsdelivr.net/gh/orioncactus/pretendard@v1.3.9/dist/web/static/pretendard.min.css') {
      return route.fulfill({ status: 200, contentType: 'text/css', body: '' });
    }
    if (url.hostname !== '127.0.0.1' || url.port !== '1421') {
      unexpected.push(url.href);
      return route.abort();
    }
    if (url.pathname.endsWith('/src/services/tauriBridge.ts')) {
      const response = await route.fetch();
      const body = await response.text();
      const marker = 'if (!isTauriEnv()) return { ok: false, offlinePreview: true };';
      if (!body.includes(marker)) throw new Error('Tauri bridge fallback changed; update the synthetic boundary fixture');
      const replacement = `if (!isTauriEnv()) {
        window.__browserTestCalls = [...(window.__browserTestCalls || []), params.proofread ? 'proofread' : 'review'];
        const update = params.proofread
          ? { edits: [{ orig: '추적보고', sugg: '추적 보고', type: 'spell', desc: '띄어쓰기' }] }
          : { detail: '리뷰가 본문을 덮어쓰면 안 됨', opinion: '합성 검토의견' };
        return { ok: true, data: { reply: '\`\`\`adr-update\\n' + JSON.stringify(update) + '\\n\`\`\`', providerUsed: 'synthetic', phiMasked: true } };
      }`;
      return route.fulfill({ response, body: body.replace(marker, replacement) });
    }
    return route.continue();
  });
  await page.addInitScript(() => {
    localStorage.clear();
    localStorage.setItem('adr_note_settings_v1', JSON.stringify({ onboardingDone: true }));
  });
  await page.goto('/');
  await expect(page.getByTestId('home-new-doc')).toBeVisible();
  return unexpected;
}

async function insideViewport(locator: Locator) {
  await expect(locator).toBeVisible();
  const box = await locator.boundingBox();
  const viewport = locator.page().viewportSize();
  expect(box).not.toBeNull();
  expect(viewport).not.toBeNull();
  expect(box!.x).toBeGreaterThanOrEqual(0);
  expect(box!.y).toBeGreaterThanOrEqual(0);
  expect(box!.x + box!.width).toBeLessThanOrEqual(viewport!.width + 1);
  expect(box!.y + box!.height).toBeLessThanOrEqual(viewport!.height + 1);
}

test('write, preview and apply one suggestion; review preserves both versions', async ({ page }, info) => {
  const unexpected = await prepare(page);
  await page.getByTestId('home-new-doc').click();
  const editor = page.locator('[data-asec="detail"] .a4-editor[contenteditable="true"]');
  await editor.fill(original);
  await page.getByRole('button', { name: '첨삭으로 →', exact: true }).click();
  const inline = page.getByTestId('ruby-inline-editor');
  await expect(inline.getByRole('button', { name: '추적 보고 적용' })).toBeVisible();
  await expect(editor).toHaveText(original);
  await page.screenshot({ path: info.outputPath('proofreading-preview.png') });
  await inline.getByRole('button', { name: '추적 보고 적용' }).click();
  await expect(editor).toHaveText(corrected);
  await page.getByRole('button', { name: '① 쓰기', exact: true }).click();
  await expect(editor).toHaveText(original);
  await page.getByRole('button', { name: '② 첨삭', exact: true }).click();
  await expect(editor).toHaveText(corrected);
  await page.getByRole('button', { name: '③ 리뷰', exact: true }).click();
  await expect(page.getByRole('button', { name: '다시 리뷰', exact: true })).toBeEnabled();
  await expect(editor).toHaveText(corrected);
  await page.getByRole('button', { name: '① 쓰기', exact: true }).click();
  await expect(editor).toHaveText(original);
  expect(await page.evaluate(() => (window as any).__browserTestCalls)).toEqual(['proofread', 'review']);
  expect(unexpected).toEqual([]);
  // Add the #35 AI-writing-to-A4 scenario here after that feature is integrated.
});

test('settings opens from library and document', async ({ page }, info) => {
  const unexpected = await prepare(page);
  for (const inDocument of [false, true]) {
    if (inDocument) await page.getByTestId('home-new-doc').click();
    await page.getByRole('button', { name: '설정', exact: true }).click();
    const wizard = page.getByTestId('onboarding-wizard');
    await expect(wizard.getByRole('heading', { name: '어떤 방식으로 AI를 연결할까요?' })).toBeVisible();
    await wizard.getByRole('button', { name: '자세한 설정' }).click();
    await expect(page.getByTestId('detailed-settings-modal')).toBeVisible();
    await page.getByRole('button', { name: '간편 설정 (카드형)' }).click();
    await expect(wizard).toBeVisible();
    await page.screenshot({ path: info.outputPath(inDocument ? 'settings-document.png' : 'settings-library.png') });
    await page.getByRole('button', { name: '초기 세팅 닫기' }).click();
  }
  expect(unexpected).toEqual([]);
});

test('narrow workspace keeps actions usable with long Korean content', async ({ page }, info) => {
  await page.setViewportSize({ width: 1024, height: 768 });
  const unexpected = await prepare(page);
  await page.getByTestId('home-new-doc').click();
  await page.locator('[data-asec="detail"] .a4-editor[contenteditable="true"]').fill('합성 사례입니다. 긴 한국어 문장이 좁은 화면에서도 자연스럽게 줄바꿈되어야 합니다. '.repeat(12));
  const longEditor = page.locator('[data-asec="detail"] .a4-editor[contenteditable="true"]');
  expect(await longEditor.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
  const settings = page.getByRole('button', { name: '설정', exact: true });
  const actions = page.getByRole('button', { name: '평가 방식 · 규칙', exact: true });
  await expect(page.locator('#chatPane')).toBeVisible();
  await expect(page.locator('#rightPane')).toBeVisible();
  await insideViewport(settings);
  await insideViewport(actions);
  await actions.click();
  await expect(page.getByRole('region', { name: '현재 적용 중인 기존 설정' })).toBeVisible();
  await page.getByRole('button', { name: '설정 닫기' }).click();
  await settings.click();
  await expect(page.getByTestId('onboarding-wizard')).toBeVisible();
  await page.getByRole('button', { name: '초기 세팅 닫기' }).click();
  await page.screenshot({ path: info.outputPath('narrow-workspace.png') });
  // Negative control proves the same geometry assertion detects a clipped action.
  await settings.evaluate(el => { (el as HTMLElement).style.transform = 'translateX(3000px)'; });
  let detected = false;
  try { await insideViewport(settings); } catch { detected = true; }
  expect(detected).toBe(true);
  expect(unexpected).toEqual([]);
});
