import { expect, test, type Page } from '@playwright/test';
import { fetchDevServerModule } from './support/devServerModule';

async function prepareTimeline(page: Page) {
  await page.route('**/*', async route => {
    const url = new URL(route.request().url());
    if (url.hostname !== '127.0.0.1' || url.port !== '1421') return route.abort();
    if (url.pathname.includes('/src/services/tauri/save.ts')) {
      const { response, body } = await fetchDevServerModule(route);
      const marker = 'if (!isTauriEnv()) return null;\n  return tauriInvoke<string[]>(\'load_cases_cmd\');';
      // Vite serves transformed JavaScript, so match its emitted function body instead.
      const emitted = 'if (!isTauriEnv()) return null;\n  return tauriInvoke("load_cases_cmd");';
      const target = body.includes(marker) ? marker : emitted;
      if (!body.includes(target)) throw new Error('loadCasesSafe fixture boundary changed');
      const replacement = `if (!isTauriEnv()) {
        const { createBlankCase } = await import('/src/data/seedCases.ts');
        const make = (time, label, tag, adr = false) => ({ time, label, tag, adr, pct: 50, single: true, detail: '합성 기록' });
        const simple = { ...createBlankCase(), id: 'browser_timeline', title: '합성 타임라인', isBlank: false, lastStep: 3,
          timeline: [make('2026-11-26 07:10', '가상약 A', '의심약 · 투약 개시'), make('2026-11-26 07:10', '가상약 B', '병용'), make('2026-11-26 10:16', '합성 증상', '이상반응 발현', true), make('2026-11-26', '가상약 C', '병용')] };
        const date = '2026-10-19';
        const report = { ...createBlankCase(), id: 'browser_timeline_record', title: '합성 시각 기록', isBlank: false, lastStep: 3,
          detail: ['# ' + date, '06:20', ' - ★ 가상약 A 1 tab [P.O]', ' - 가상약 B 1 tab [P.O]',
            '06:26', ' - 가상약 C 1 amp [MIV]', '09:03 ★ nausea 호소함',
            '13:40 울렁거리던 건 좋아졌어', '22:15 nausea 없음'].join('\\n'),
          suspectRows: [{ drug: '가상약 A', startDate: date, endDate: '', dose: '1', doseNote: '', indication: '', action: '', rechallenge: '' }],
          concomRows: ['가상약 B','가상약 C'].map(drug => ({ drug, startDate: date, endDate: '', dose: '1', doseNote: '', note: '', action: '' })),
          adrRows: [{ term: '오심', startDate: date, endDate: date, timeNote: '', outcome: '회복됨', sae: '', action: '' }],
          timeline: [make('2026-10-20 07:00', '후속 관찰', '경과 추적', true),
            make(date, '가상약 A', '의심약 · 투약 개시'), make(date, '가상약 C', '병용'),
            make('날짜 불명', '별도 기록', '경과 추적', true), make(date, '가상약 B', '병용'),
            make(date, '오심', '이상반응 발현', true), make(date + ' 22:15', '오심', '회복됨', true)] };
        return [simple, report].map(item => JSON.stringify(item));
      }
      return tauriInvoke("load_cases_cmd");`;
      return route.fulfill({ response, body: body.replace(target, replacement) });
    }
    return route.continue();
  });
  await page.addInitScript(() => { localStorage.clear(); localStorage.setItem('adr_note_settings_v1', JSON.stringify({ onboardingDone: true })); });
}

test('synthetic timeline remains readable in wide and narrow views', async ({ page }, info) => {
  await prepareTimeline(page);
  for (const width of [1440, 1024]) {
    await page.setViewportSize({ width, height: 900 });
    await page.goto('/');
    const arrival = page.locator('#arrival');
    if (await arrival.isVisible().catch(() => false)) await arrival.click({ timeout: 2000 }).catch(() => {});
    await expect(arrival).toBeHidden();
    await page.getByTestId('doc-card-browser_timeline').locator('.doc-card-open').click();
    const timeline = page.getByTestId('vertical-timeline');
    await expect(timeline.getByRole('heading', { name: '2026-11-26', exact: true })).toHaveCount(1);
    await expect(timeline.locator('.tl-time').getByText('2026-11-26', { exact: true })).toHaveCount(0);
    await expect(timeline.getByText('동시 투여 2건')).toBeVisible();
    await expect(timeline.getByText('시각 미기록')).toBeVisible();
    for (const entry of await timeline.locator('.tl-entry').all()) {
      expect(await entry.evaluate((element) => getComputedStyle(element).borderLeftWidth)).toBe('0px');
    }
    // 위쪽 카드의 높이가 바뀌어도 같은 그림이 나오도록, 소수점 위치에서 생기는 반올림 차이를 없앤다.
    await timeline.scrollIntoViewIfNeeded();
    await timeline.evaluate((element) => {
      const { top } = element.getBoundingClientRect();
      (element as HTMLElement).style.cssText += `position: relative; top: ${Math.round(top) - top}px;`;
    });
    await timeline.screenshot({ path: info.outputPath(`timeline-vertical-${width}.png`) });
    if (process.env.ADR_VISUAL_SNAPSHOTS === '1') {
      await expect.soft(timeline).toHaveScreenshot(`timeline-vertical-${width}.png`, { maxDiffPixelRatio: 0.002 });
    }
    await page.locator('#rightPane').getByRole('button', { name: '가로 차트' }).click();
    const modal = page.getByTestId('timeline-horizontal-modal');
    await expect(modal.locator('.htl-sub').getByText(/2026-11-26/)).toHaveCount(0);
    await expect(modal.getByText('동시 투여 2건')).toBeVisible();
    await expect(modal.getByRole('button', { name: /가상약 C.*시점 상세/ })).toBeVisible();
    await modal.screenshot({ path: info.outputPath(`timeline-horizontal-${width}.png`) });
    if (process.env.ADR_VISUAL_SNAPSHOTS === '1') {
      await expect.soft(modal).toHaveScreenshot(`timeline-horizontal-${width}.png`, { maxDiffPixelRatio: 0.002 });
    }
  }
});

test('record clocks survive in a saved timeline and days have a single heading', async ({ page }) => {
  await prepareTimeline(page);
  for (const width of [1440, 1024]) {
    await page.setViewportSize({ width, height: 900 });
    await page.goto('/');
    const arrival = page.locator('#arrival');
    if (await arrival.isVisible().catch(() => false)) await arrival.click({ timeout: 2000 }).catch(() => {});
    await expect(arrival).toBeHidden();
    await page.getByTestId('doc-card-browser_timeline_record').locator('.doc-card-open').click();
    const timeline = page.getByTestId('vertical-timeline');
    await expect(timeline.getByRole('heading')).toHaveText(['2026-10-19', '2026-10-20', '날짜 확인 필요']);
    const firstDay = timeline.locator('.tl-day').first();
    await expect(firstDay.locator('.tl-clock')).toHaveText(['06:20', '06:26', '09:03', '22:15']);
    await expect(firstDay.getByText('동시 투여 2건', { exact: true })).toHaveCount(1);
    await expect(firstDay.getByText('2026-10-19', { exact: true })).toHaveCount(1);
    await expect(timeline.getByText('날짜 불명', { exact: true })).toBeVisible();
  }
});
