import { expect, test } from '@playwright/test';
import { createBlankCase } from '../../src/data/seedCases';
import { prepare, seedSyntheticCase } from './support/workspaceHarness';

const pair = (code: string, ko: string, en: string) => [
  { code, term: ko, ptCode: code, currency: 'Y', lang: 'ko' },
  { code, term: en, ptCode: code, currency: 'Y', lang: 'en' },
];

const DICTIONARY = [
  ...pair('10999991', '가상식도염', 'Reflux esophagitis'),
  ...pair('10999992', '가상식도염', 'Reflux oesophagitis'),
  ...pair('10999993', '두통', 'Headache'),
  ...pair('10999995', '위염', 'Gastritis'),
];

/** One confirmed diagnosis, then a confirmed, an ambiguous and an unregistered reaction. */
function collapsedCase(): ReturnType<typeof createBlankCase> {
  const terms = ['두통', '가상식도염', '미등록증상'];
  return {
    ...createBlankCase(),
    id: 'synth_review_collapsed',
    title: '합성 접힘 리뷰',
    shortLabel: '합성 접힘 리뷰',
    isBlank: false,
    lastStep: 3,
    dateSort: '2026-12-18',
    dx: '위염',
    detail: `${terms.join(', ')} 소견.`,
    adrRows: terms.map((term) => ({
      term, meddra: '', startDate: '', endDate: '', timeNote: '', outcome: '', sae: '', action: '',
    })),
  };
}

for (const viewport of [{ width: 1024, height: 768 }, { width: 1440, height: 900 }]) {
  test(`collapsed review terms stay on short lines and keep unresolved terms visible at ${viewport.width}×${viewport.height}`, async ({ page }, info) => {
    await page.setViewportSize(viewport);
    const unexpected = await prepare(page);
    await page.addInitScript((rows) => {
      (window as unknown as { __browserMeddraRows?: unknown }).__browserMeddraRows = rows;
    }, DICTIONARY);
    await seedSyntheticCase(page, collapsedCase());
    const rightPane = page.locator('#rightPane');
    await expect(rightPane.getByText('MedDRA 표준 용어 (5)')).toBeVisible();
    const card = rightPane.locator('.meddra-review-card');
    await expect(card.locator('.meddra-term')).toHaveCount(4);
    await expect(card.locator('table:visible')).toHaveCount(0);

    const lines = card.locator('.meddra-term-summary');
    await expect(lines.filter({ hasText: '두통' })).toContainText('두통 (10999993)');
    await expect(lines.filter({ hasText: '두통' }).getByText('확정')).toBeVisible();
    await expect(lines.filter({ hasText: '가상식도염' }).getByText('선택 필요')).toBeVisible();
    await expect(lines.filter({ hasText: '미등록증상' }).getByText('일치 없음', { exact: true })).toBeVisible();
    await expect(card.locator('.meddra-term.needs-attention')).toHaveCount(2);

    // Nothing is clipped sideways, and each short term takes one or two text lines.
    const boxes = await lines.evaluateAll((items) => items.map((item) => ({
      fits: item.scrollWidth <= item.clientWidth + 1,
      height: item.getBoundingClientRect().height,
    })));
    expect(boxes.every((box) => box.fits && box.height <= 48)).toBe(true);
    const collapsedHeight = (await card.boundingBox())!.height;
    await card.scrollIntoViewIfNeeded();
    await page.screenshot({ path: info.outputPath(`meddra-review-collapsed-${viewport.width}.png`) });

    // Keyboard unfolds one term without touching the others.
    await lines.filter({ hasText: '두통' }).focus();
    await page.keyboard.press('Enter');
    await expect(card.getByRole('button', { name: '두통 (10999993) 복사' })).toBeVisible();
    await expect(card.locator('table:visible')).toHaveCount(1);
    await rightPane.getByRole('button', { name: '모두 펼치기' }).click();
    await expect(card.locator('table:visible')).toHaveCount(4);
    expect((await card.boundingBox())!.height).toBeGreaterThan(collapsedHeight * 1.8);
    expect(unexpected).toEqual([]);
  });
}
