import { expect, test } from '@playwright/test';

test('synthetic timeline remains readable in wide and narrow views', async ({ page }, info) => {
  await page.route('**/*', async route => {
    const url = new URL(route.request().url());
    if (url.hostname !== '127.0.0.1' || url.port !== '1421') return route.abort();
    if (url.pathname.endsWith('/src/services/tauriBridge.ts')) {
      const response = await route.fetch();
      const body = await response.text();
      const marker = 'if (!isTauriEnv()) return null;\n  return tauriInvoke<string[]>(\'load_cases_cmd\');';
      // Vite serves transformed JavaScript, so match its emitted function body instead.
      const emitted = 'if (!isTauriEnv()) return null;\n  return tauriInvoke("load_cases_cmd");';
      const target = body.includes(marker) ? marker : emitted;
      if (!body.includes(target)) throw new Error('loadCasesSafe fixture boundary changed');
      const replacement = `if (!isTauriEnv()) {
        const { createBlankCase } = await import('/src/data/seedCases.ts');
        const make = (time, label, tag, adr = false) => ({ time, label, tag, adr, pct: 50, single: true, detail: '합성 기록' });
        return [JSON.stringify({ ...createBlankCase(), id: 'browser_timeline', title: '합성 타임라인', isBlank: false, lastStep: 3,
          timeline: [make('2026-11-26 07:10', '가상약 A', '의심약 · 투약 개시'), make('2026-11-26 07:10', '가상약 B', '병용'), make('2026-11-26 10:16', '합성 증상', '이상반응 발현', true), make('2026-11-26', '가상약 C', '병용')] })];
      }
      return tauriInvoke("load_cases_cmd");`;
      return route.fulfill({ response, body: body.replace(target, replacement) });
    }
    return route.continue();
  });
  await page.addInitScript(() => { localStorage.clear(); localStorage.setItem('adr_note_settings_v1', JSON.stringify({ onboardingDone: true })); });
  for (const width of [1440, 1024]) {
    await page.setViewportSize({ width, height: 900 });
    await page.goto('/');
    await page.getByTestId('doc-card-browser_timeline').locator('.doc-card-open').click();
    const timeline = page.getByTestId('vertical-timeline');
    await expect(timeline.getByText('동시 투여 2건')).toBeVisible();
    await expect(timeline.getByText('시각 미기록')).toBeVisible();
    for (const entry of await timeline.locator('.tl-entry').all()) {
      expect(await entry.evaluate((element) => getComputedStyle(element).borderLeftWidth)).toBe('0px');
    }
    await timeline.screenshot({ path: info.outputPath(`timeline-vertical-${width}.png`) });
    if (process.env.ADR_VISUAL_SNAPSHOTS === '1') {
      await expect(timeline).toHaveScreenshot(`timeline-vertical-${width}.png`, { maxDiffPixelRatio: 0.002 });
    }
    await page.locator('#rightPane').getByRole('button', { name: '가로 차트' }).click();
    const modal = page.getByTestId('timeline-horizontal-modal');
    await expect(modal.getByText('동시 투여 2건')).toBeVisible();
    await expect(modal.getByRole('button', { name: /가상약 C.*시점 상세/ })).toBeVisible();
    await modal.screenshot({ path: info.outputPath(`timeline-horizontal-${width}.png`) });
    if (process.env.ADR_VISUAL_SNAPSHOTS === '1') {
      await expect(modal).toHaveScreenshot(`timeline-horizontal-${width}.png`, { maxDiffPixelRatio: 0.002 });
    }
  }
});
