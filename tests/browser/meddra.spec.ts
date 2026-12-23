import { expect, test, type Locator, type Page } from '@playwright/test';
import { createBlankCase } from '../../src/data/seedCases';
import { prepare, seedSyntheticCase } from './support/workspaceHarness';

const MEDDRA_ROWS = [
  { code: '10038262', term: 'Reflux esophagitis', ptCode: '10038262', currency: 'Y', lang: 'en' },
  { code: '10038262', term: '역류성 식도염', ptCode: '10038262', currency: 'Y', lang: 'ko' },
  { code: '10038263', term: 'Reflux oesophagitis', ptCode: '10038263', currency: 'Y', lang: 'en' },
  { code: '10038263', term: '역류성 식도염', ptCode: '10038263', currency: 'Y', lang: 'ko' },
  { code: '10008882', term: 'Chronic superficial gastritis', ptCode: '10008882', currency: 'Y', lang: 'en' },
  { code: '10008882', term: '만성 표재성 위염', ptCode: '10008882', currency: 'Y', lang: 'ko' },
  { code: '10020772', term: '고혈압', ptCode: '10020772', currency: 'Y', lang: 'ko' },
  { code: '10020772', term: 'Hypertension', ptCode: '10020772', currency: 'Y', lang: 'en' },
  { code: '10012601', term: '당뇨병', ptCode: '10012601', currency: 'Y', lang: 'ko' },
  { code: '10012601', term: 'Diabetes mellitus', ptCode: '10012601', currency: 'Y', lang: 'en' },
  { code: '10003050', term: '위염', ptCode: '10003050', currency: 'Y', lang: 'ko' },
  { code: '10003050', term: 'Gastritis', ptCode: '10003050', currency: 'Y', lang: 'en' },
  { code: '10012401', term: '두드러기', ptCode: '10012401', currency: 'Y', lang: 'ko' },
  { code: '10012401', term: 'Urticaria', ptCode: '10012401', currency: 'Y', lang: 'en' },
];

const FOUR_LINE = [
  'Assessment & Plan',
  'Reflux esophagitis, minimal',
  'Chronic superficial gastritis CLO Negative',
  '메드라 코드좀',
].join('\n');

const FOUR_LINE_REPLY = JSON.stringify({
  items: [
    { spanId: 'S0001', quote: 'Assessment & Plan', role: 'context', decision: 'exclude', queries: [] },
    { spanId: 'S0002', quote: 'Reflux esophagitis, minimal', role: 'diagnosis', decision: 'lookup', queries: ['Reflux esophagitis'] },
    { spanId: 'S0003', quote: 'Chronic superficial gastritis CLO Negative', role: 'diagnosis', decision: 'lookup', queries: ['Chronic superficial gastritis'] },
    { spanId: 'S0004', quote: '메드라 코드좀', role: 'context', decision: 'exclude', queries: [] },
  ],
  notes: [],
});

async function armMeddra(page: Page, rows: typeof MEDDRA_ROWS) {
  await page.addInitScript((value) => {
    (window as unknown as { __browserMeddraRows?: unknown }).__browserMeddraRows = value;
    (window as unknown as { __browserMeddraSearches?: unknown }).__browserMeddraSearches = [];
  }, rows);
  await page.evaluate((value) => {
    (window as unknown as { __browserMeddraRows?: unknown }).__browserMeddraRows = value;
    (window as unknown as { __browserMeddraSearches?: unknown }).__browserMeddraSearches = [];
  }, rows);
}

async function readClipboard(page: Page): Promise<string> {
  const raw = await page.evaluate(() => navigator.clipboard.readText());
  // Windows clipboard converts LF to CRLF; compare content with normalized line endings.
  return raw.replace(/\r\n/g, '\n');
}

async function expandAllTerms(pane: Locator) {
  await pane.getByRole('button', { name: '모두 펼치기' }).click();
  await expect(pane.getByRole('button', { name: '모두 접기' })).toBeVisible();
}

async function expectSingleLineCells(page: Page, tableWrapSelector: string) {
  const wrap = page.locator(tableWrapSelector).first();
  await expect(wrap).toBeVisible();
  expect(await wrap.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
  const rows = wrap.locator('tbody tr');
  expect(await rows.count()).toBeGreaterThan(0);
  const firstRow = rows.first();
  expect(await firstRow.locator('td').first().evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
  expect(await firstRow.evaluate((el) => getComputedStyle(el).display)).toBe('grid');
  const wrapBox = (await wrap.boundingBox())!;
  const boxes = await firstRow.locator('td').evaluateAll((cells) => cells.map((cell) => {
    const rect = cell.getBoundingClientRect();
    return { x: rect.x, y: rect.y, width: rect.width, height: rect.height, overflow: cell.scrollWidth <= cell.clientWidth + 1, userSelect: getComputedStyle(cell).userSelect };
  }));
  expect(boxes).toHaveLength(4);
  expect(boxes.every((box) => box.overflow)).toBe(true);
  // Stacked order inside the same row: 원문 → 한글명 (코드) → 영문명, icon on the right.
  expect(boxes[1].y).toBeGreaterThanOrEqual(boxes[0].y + boxes[0].height - 1);
  expect(boxes[2].y).toBeGreaterThanOrEqual(boxes[1].y + boxes[1].height - 1);
  expect(boxes[3].x).toBeGreaterThanOrEqual(boxes[0].x + boxes[0].width - 1);
  expect(boxes[3].y).toBeLessThanOrEqual(boxes[0].y + 2);
  expect(boxes[3].x + boxes[3].width).toBeLessThanOrEqual(wrapBox.x + wrapBox.width + 1);
  expect(boxes[0].width).toBeGreaterThanOrEqual(wrapBox.width * 0.6);
  expect(boxes[1].width).toBeGreaterThanOrEqual(wrapBox.width * 0.6);
  expect(boxes.every((box) => box.userSelect !== 'none')).toBe(true);
}

for (const viewport of [{ width: 920, height: 680 }, { width: 1440, height: 900 }]) {
  test(`chat MedDRA table keeps originals/English readable and copies exact values at ${viewport.width}×${viewport.height}`, async ({ page, context }, info) => {
    await context.grantPermissions(['clipboard-read', 'clipboard-write']);
    await page.setViewportSize(viewport);
    const unexpected = await prepare(page);
    await armMeddra(page, MEDDRA_ROWS);
    await page.evaluate((reply) => {
      (window as unknown as { __browserMeddraAiReply?: string }).__browserMeddraAiReply = reply;
    }, FOUR_LINE_REPLY);
    await page.getByTestId('home-new-doc').click();
    const editor = page.locator('[data-asec="detail"] .a4-editor[contenteditable="true"]');
    await page.locator('#chatInput').fill(FOUR_LINE);
    await page.getByRole('button', { name: '보내기' }).click();

    const result = page.getByTestId('meddra-chat-result');
    await expect(result).toBeVisible();
    await expect(result.locator('tbody tr')).toHaveCount(2);
    expect(await result.locator('.meddra-original-text').allTextContents()).toEqual([
      'Reflux esophagitis, minimal',
      'Chronic superficial gastritis CLO Negative',
    ]);
    const tableText = (await result.locator('table').textContent()) || '';
    expect(tableText).toContain('역류성 식도염 (10038262)');
    expect(tableText).toContain('Reflux esophagitis');
    expect(tableText).toContain('만성 표재성 위염 (10008882)');
    expect(tableText).toContain('Chronic superficial gastritis');
    expect(tableText).not.toContain('Assessment & Plan');
    expect(tableText).not.toContain('메드라 코드좀');
    await expect(editor).toHaveText('');
    expect(await page.evaluate(() => (window as unknown as Record<string, unknown>).__browserTestCalls)).toEqual(['meddra-interpret']);
    await expectSingleLineCells(page, '.meddra-table-wrap');
    await result.evaluate((element) => {
      const box = element.closest('.chat-messages') as HTMLElement | null;
      if (box) box.scrollTop += element.getBoundingClientRect().top - box.getBoundingClientRect().top - 8;
      window.scrollTo(0, 0);
    });
    await page.screenshot({ path: info.outputPath(`meddra-chat-${viewport.width}.png`) });
    if (viewport.width === 920) {
      await result.evaluate((element) => {
        const box = element.closest('.chat-messages') as HTMLElement | null;
        if (box) box.scrollTop += element.getBoundingClientRect().bottom - box.getBoundingClientRect().bottom + 8;
      });
      await page.screenshot({ path: info.outputPath('meddra-chat-920-end.png') });
    }

    // Row copy: exact Korean LLT name (code) only, with temporary check feedback.
    const secondRowCopy = result.getByRole('button', { name: '만성 표재성 위염 (10008882) 복사' });
    await secondRowCopy.click();
    await expect.poll(() => readClipboard(page)).toBe('만성 표재성 위염 (10008882)');
    await expect(secondRowCopy.locator('path[d^="M5 12.5"]')).toHaveCount(1);
    await expect(result.getByRole('button', { name: '역류성 식도염 (10038262) 복사' }).locator('path[d^="M5 12.5"]')).toHaveCount(0);

    // Keyboard activation copies the exact row value.
    const firstRowCopy = result.getByRole('button', { name: '역류성 식도염 (10038262) 복사' });
    await firstRowCopy.focus();
    expect(await firstRowCopy.evaluate((el) => document.activeElement === el)).toBe(true);
    await page.keyboard.press('Enter');
    await expect.poll(() => readClipboard(page)).toBe('역류성 식도염 (10038262)');

    await result.getByRole('button', { name: '확정한 한글 LLT명 (코드) 목록 복사' }).click();
    await expect.poll(() => readClipboard(page)).toBe('역류성 식도염 (10038262)\n만성 표재성 위염 (10008882)');
    await result.getByRole('button', { name: '확정한 MedDRA 표 복사' }).click();
    await expect.poll(() => readClipboard(page)).toBe([
      '구분\t한글명 (코드)\t영문 LLT명',
      '진단명\t역류성 식도염 (10038262)\tReflux esophagitis',
      '진단명\t만성 표재성 위염 (10008882)\tChronic superficial gastritis',
    ].join('\n'));
    const copiedTable = await readClipboard(page);
    expect(copiedTable).not.toContain('Reflux esophagitis, minimal');
    expect(copiedTable).not.toContain('Chronic superficial gastritis CLO Negative');
    expect(unexpected).toEqual([]);
  });
}

test('chat Korean-only search compares both same-name LLT codes without auto-confirming and copies exact rows', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.setViewportSize({ width: 920, height: 680 });
  const unexpected = await prepare(page);
  await armMeddra(page, MEDDRA_ROWS);
  await page.getByTestId('home-new-doc').click();
  await page.locator('#chatInput').fill('역류성 식도염 메드라 코드 알려줘');
  await page.getByRole('button', { name: '보내기' }).click();

  const result = page.getByTestId('meddra-chat-result');
  await expect(result).toBeVisible();
  await expect(result.locator('tbody tr')).toHaveCount(2);
  expect(await result.locator('.meddra-original-text').allTextContents()).toEqual(['역류성 식도염', '역류성 식도염']);
  const text = (await result.locator('table').textContent()) || '';
  expect(text).toContain('역류성 식도염 (10038262)');
  expect(text).toContain('Reflux esophagitis');
  expect(text).toContain('역류성 식도염 (10038263)');
  expect(text).toContain('Reflux oesophagitis');
  const radios = result.getByRole('radio');
  await expect(radios).toHaveCount(2);
  expect(await result.getByRole('radio', { name: '후보 선택: 역류성 식도염 (10038262)' }).isChecked()).toBe(false);
  expect(await result.getByRole('radio', { name: '후보 선택: 역류성 식도염 (10038263)' }).isChecked()).toBe(false);
  await expect(result.getByRole('button', { name: '확정한 한글 LLT명 (코드) 목록 복사' })).toBeDisabled();
  expect(await page.evaluate(() => (window as unknown as Record<string, unknown>).__browserTestCalls ?? [])).toEqual([]);

  await result.getByRole('radio', { name: '후보 선택: 역류성 식도염 (10038263)' }).check();
  await result.getByRole('button', { name: '역류성 식도염 (10038263) 복사' }).click();
  await expect.poll(() => readClipboard(page)).toBe('역류성 식도염 (10038263)');
  await result.getByRole('button', { name: '확정한 한글 LLT명 (코드) 목록 복사' }).click();
  await expect.poll(() => readClipboard(page)).toBe('역류성 식도염 (10038263)');
  expect(unexpected).toEqual([]);
});

for (const viewport of [{ width: 920, height: 680 }, { width: 1440, height: 900 }]) {
  test(`review MedDRA panel groups roles, keeps original/code pairing and copies exact values at ${viewport.width}×${viewport.height}`, async ({ page, context }, info) => {
    await context.grantPermissions(['clipboard-read', 'clipboard-write']);
    await page.setViewportSize(viewport);
    const unexpected = await prepare(page);
    await armMeddra(page, MEDDRA_ROWS);
    const synthetic = createBlankCase();
    Object.assign(synthetic, {
      id: 'synth_meddra_review',
      dateSort: '2026-12-17',
      shortLabel: '합성 MedDRA 리뷰',
      title: '합성 MedDRA 리뷰 패널',
      isBlank: false,
      lastStep: 3,
      dx: '고혈압, 당뇨병',
      detail: '과거력: 고혈압으로 치료 중.\n가상약 A는 위염 목적으로 투여.\n두드러기 발생.',
      rawEmr: '',
      suspectRows: [{
        drug: '가상약 A 10mg PO', kpicQuery: '가상약 A', dose: '1', doseNote: '', freq: '1', interval: '1',
        startDate: '', endDate: '', indication: '위염', meddraCode: '', action: '', rechallenge: '', lot: '',
      }],
      concomRows: [{
        drug: '가상약 B 5mg PO', kpicQuery: '가상약 B', dose: '1', doseNote: '', freq: '1', interval: '1',
        startDate: '', endDate: '', indication: '당뇨병', meddraCode: '', action: '', note: '',
      }],
      adrRows: [{
        term: '두드러기', meddra: '10012401', startDate: '', endDate: '', timeNote: '', outcome: '', sae: '', action: '',
      }],
      meddra: [],
      meddraReviewTerms: [{
        original: '과거력: 고혈압으로 치료 중.',
        role: 'history',
        decision: 'lookup',
        code: '10020772',
        koName: '고혈압',
        enName: 'Hypertension',
        status: 'confirmed',
        sourceLabel: '상세내용',
      }],
    });
    await seedSyntheticCase(page, synthetic);

    const rightPane = page.locator('#rightPane');
    await expect(rightPane.getByText('MedDRA 표준 용어 (6)')).toBeVisible();
    await expandAllTerms(rightPane);
    const diagnosis = rightPane.getByRole('region', { name: '진단명 MedDRA 표준 용어' });
    const history = rightPane.getByRole('region', { name: '과거력 MedDRA 표준 용어' });
    const suspect = rightPane.getByRole('region', { name: '의심약 투여목적 MedDRA 표준 용어' });
    const concom = rightPane.getByRole('region', { name: '병용약 투여목적 MedDRA 표준 용어' });
    const adr = rightPane.getByRole('region', { name: '이상반응 MedDRA 표준 용어' });
    await expect(diagnosis).toBeVisible();
    await expect(history).toContainText('과거력: 고혈압으로 치료 중.');
    await expect(history).toContainText('고혈압 (10020772)');
    await expect(history).toContainText('Hypertension');
    await expect(suspect).toContainText('대상 약물: 가상약 A 10mg PO');
    await expect(suspect).toContainText('위염 (10003050)');
    await expect(suspect).toContainText('Gastritis');
    await expect(concom).toContainText('대상 약물: 가상약 B 5mg PO');
    await expect(concom).toContainText('당뇨병 (10012601)');
    await expect(adr).toContainText('두드러기 (10012401)');
    await expect(adr).toContainText('Urticaria');
    await expect(adr.getByRole('button', { name: '두드러기 (10012401) 이상반응 표에 적용' })).toBeVisible();
    await expect(diagnosis.getByRole('button', { name: /이상반응 표에 적용/ })).toHaveCount(0);
    await expect(suspect.getByRole('button', { name: /이상반응 표에 적용/ })).toHaveCount(0);
    const card = rightPane.locator('.meddra-review-card');
    await card.evaluate((element) => {
      const body = element.closest('.right-pane-body') as HTMLElement | null;
      if (body) body.scrollTop += element.getBoundingClientRect().top - body.getBoundingClientRect().top - 8;
      window.scrollTo(0, 0);
    });
    const cardMetrics = await card.evaluate((element) => ({
      clientHeight: element.clientHeight,
      scrollHeight: element.scrollHeight,
    }));
    expect(cardMetrics.clientHeight).toBeGreaterThanOrEqual(cardMetrics.scrollHeight - 1);
    await page.screenshot({ path: info.outputPath(`meddra-review-${viewport.width}.png`) });
    await adr.evaluate((element) => {
      const body = element.closest('.right-pane-body') as HTMLElement | null;
      if (body) body.scrollTop += element.getBoundingClientRect().top - body.getBoundingClientRect().top - 8;
    });
    await page.screenshot({ path: info.outputPath(`meddra-review-adr-${viewport.width}.png`) });

    await expectSingleLineCells(page, '.meddra-review-card .meddra-table-wrap');
    await rightPane.getByText('MedDRA 표준 용어 (6)').scrollIntoViewIfNeeded();

    await suspect.getByRole('button', { name: '위염 (10003050) 복사' }).click();
    await expect.poll(() => readClipboard(page)).toBe('위염 (10003050)');

    await diagnosis.getByRole('button', { name: '확정한 한글 LLT명 (코드) 목록 복사' }).click();
    await expect.poll(() => readClipboard(page)).toBe('고혈압 (10020772)\n당뇨병 (10012601)');
    await suspect.getByRole('button', { name: '확정한 MedDRA 표 복사' }).click();
    await expect.poll(() => readClipboard(page)).toBe([
      '구분\t대상 약물\t한글명 (코드)\t영문 LLT명',
      '의심약 투여목적\t가상약 A 10mg PO\t위염 (10003050)\tGastritis',
    ].join('\n'));

    // Tab switch and copy do not call AI.
    const before = await page.evaluate(() => (window as unknown as Record<string, unknown>).__browserTestCalls ?? []);
    await rightPane.getByRole('tab', { name: /교정/ }).click();
    await rightPane.getByRole('tab', { name: '리뷰' }).click();
    await expect(rightPane.getByText('MedDRA 표준 용어 (6)')).toBeVisible();
    const after = await page.evaluate(() => (window as unknown as Record<string, unknown>).__browserTestCalls ?? []);
    expect(before).toEqual([]);
    expect(after).toEqual([]);
    expect(unexpected).toEqual([]);
  });
}

const AUTOMAP_ROWS = [
  { code: '10999991', term: '가상식도염', ptCode: '10999991', currency: 'Y', lang: 'ko' },
  { code: '10999991', term: 'Reflux esophagitis', ptCode: '10999991', currency: 'Y', lang: 'en' },
  { code: '10999992', term: '가상식도염', ptCode: '10999992', currency: 'Y', lang: 'ko' },
  { code: '10999992', term: 'Reflux oesophagitis', ptCode: '10999992', currency: 'Y', lang: 'en' },
  { code: '10999993', term: '두통', ptCode: '10999993', currency: 'Y', lang: 'ko' },
  { code: '10999993', term: 'Headache', ptCode: '10999993', currency: 'Y', lang: 'en' },
  { code: '10999995', term: '위염', ptCode: '10999995', currency: 'Y', lang: 'ko' },
  { code: '10999995', term: 'Gastritis', ptCode: '10999995', currency: 'Y', lang: 'en' },
];

function automapCase(id: string, title: string, terms: string[], meddraCode = ''): ReturnType<typeof createBlankCase> {
  const blank = createBlankCase();
  return {
    ...blank,
    id,
    title,
    shortLabel: title.slice(0, 10),
    isBlank: false,
    lastStep: 3,
    dateSort: '2026-12-18',
    detail: `${terms.join(', ')} 소견.`,
    rawEmr: '',
    adrRows: terms.map((term) => ({
      term,
      meddra: meddraCode,
      startDate: '',
      endDate: '',
      timeNote: '',
      outcome: '',
      sae: '',
      action: '',
    })),
    suspectRows: [],
    concomRows: [],
    meddra: [],
  };
}

test('actual review auto-mapping keeps same-name candidates unconfirmed through selection, copy, edit, delete, and reopen', async ({ page, context }, info) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.setViewportSize({ width: 920, height: 680 });
  const unexpected = await prepare(page);
  await armMeddra(page, AUTOMAP_ROWS as typeof MEDDRA_ROWS);
  const doc = automapCase('synth_review_automap', '합성 자동 매핑 리뷰', ['가상식도염']);
  await seedSyntheticCase(page, doc);
  const rightPane = page.locator('#rightPane');
  await rightPane.getByRole('button', { name: '자동 판정' }).click();
  await expect.poll(() => page.evaluate(() => (window as unknown as Record<string, unknown>).__browserTestCalls ?? [])).toContain('review');
  await expect.poll(() => page.evaluate(() => ((window as unknown as Record<string, unknown>).__browserMeddraSearches as string[] | undefined) ?? [])).toContain('가상식도염');
  await expect(rightPane.getByText('MedDRA 표준 용어 (2)')).toBeVisible();
  const adr = rightPane.getByRole('region', { name: '이상반응 MedDRA 표준 용어' });
  // The unresolved choice stands out before anything is unfolded.
  const choice = adr.locator('.meddra-term');
  await expect(choice).toHaveCount(1);
  await expect(choice).toHaveClass(/needs-attention/);
  await expect(choice.locator('.meddra-term-count')).toHaveText('후보 2건');
  await expect(choice.locator('.meddra-term-summary').getByText('선택 필요')).toBeVisible();
  await expect(adr.locator('table')).toBeHidden();
  await choice.locator('.meddra-term-summary').click();
  await expect(adr.locator('tbody tr')).toHaveCount(2);
  expect(await adr.locator('.meddra-original-text').allTextContents()).toEqual(['가상식도염', '가상식도염']);
  const text = (await adr.textContent()) || '';
  expect(text).toContain('가상식도염 (10999991)');
  expect(text).toContain('Reflux esophagitis');
  expect(text).toContain('가상식도염 (10999992)');
  expect(text).toContain('Reflux oesophagitis');
  await expect(adr.getByRole('radio', { name: '후보 선택: 가상식도염 (10999991)' })).not.toBeChecked();
  await expect(adr.getByRole('radio', { name: '후보 선택: 가상식도염 (10999992)' })).not.toBeChecked();
  await expect(adr.getByRole('button', { name: '확정한 한글 LLT명 (코드) 목록 복사' })).toBeDisabled();
  await expect(adr.getByRole('button', { name: '확정한 MedDRA 표 복사' })).toBeDisabled();

  await adr.getByRole('radio', { name: '후보 선택: 가상식도염 (10999992)' }).check();
  await expect(choice).not.toHaveClass(/needs-attention/);
  await expect(choice.locator('.meddra-term-summary')).toContainText('가상식도염 (10999992)');
  await adr.getByRole('button', { name: '가상식도염 (10999992) 복사' }).click();
  await expect.poll(() => readClipboard(page)).toBe('가상식도염 (10999992)');
  await adr.getByRole('button', { name: '확정한 한글 LLT명 (코드) 목록 복사' }).click();
  await expect.poll(() => readClipboard(page)).toBe('가상식도염 (10999992)');
  await adr.evaluate((element) => {
    const body = element.closest('.right-pane-body') as HTMLElement | null;
    if (body) body.scrollTop += element.getBoundingClientRect().top - body.getBoundingClientRect().top - 8;
    window.scrollTo(0, 0);
  });
  await expect(adr).toBeInViewport();
  const cardMetrics = await rightPane.locator('.meddra-review-card').evaluate((element) => ({
    clientHeight: element.clientHeight,
    scrollHeight: element.scrollHeight,
  }));
  expect(cardMetrics.clientHeight).toBeGreaterThanOrEqual(cardMetrics.scrollHeight - 1);
  await page.screenshot({ path: info.outputPath('meddra-review-automap-920.png') });

  const termInput = page.getByLabel('이상반응명 1');
  await termInput.fill('두통');
  await expect(rightPane.getByText('MedDRA 표준 용어 (1)')).toBeVisible();
  const edited = rightPane.getByRole('region', { name: '이상반응 MedDRA 표준 용어' });
  await expect(edited).toContainText('두통 (10999993)');
  await expect(edited).not.toContainText('10999991');
  await expect(edited).not.toContainText('10999992');
  await edited.getByRole('button', { name: '확정한 한글 LLT명 (코드) 목록 복사' }).click();
  await expect.poll(() => readClipboard(page)).toBe('두통 (10999993)');

  await expect.poll(() => page.evaluate(() => {
    const raw = localStorage.getItem('adr_browser_case_synth_review_automap');
    const saved = raw ? JSON.parse(raw) : null;
    return saved?.adrRows?.[0]?.term ?? null;
  })).toBe('두통');
  await page.reload();
  await expect(page.getByTestId('home-library')).toBeVisible();
  await page.locator('.doc-card').filter({ hasText: '합성 자동 매핑 리뷰' }).locator('.doc-card-open').click();
  const reopenedPane = page.locator('#rightPane');
  await expect(reopenedPane.getByText('MedDRA 표준 용어 (1)')).toBeVisible();
  await expect(reopenedPane.getByRole('region', { name: '이상반응 MedDRA 표준 용어' })).toContainText('두통 (10999993)');

  await page.getByRole('button', { name: '이상반응 행 삭제 1' }).click();
  await expect(reopenedPane.getByText('MedDRA 표준 용어 (0)')).toBeVisible();
  await expect(reopenedPane.getByText('감지된 용어 없음')).toBeVisible();
  await expect.poll(() => page.evaluate(() => {
    const raw = localStorage.getItem('adr_browser_case_synth_review_automap');
    const saved = raw ? JSON.parse(raw) : null;
    return saved?.adrRows?.length ?? -1;
  })).toBe(0);
  await page.reload();
  await expect(page.getByTestId('home-library')).toBeVisible();
  await page.locator('.doc-card').filter({ hasText: '합성 자동 매핑 리뷰' }).locator('.doc-card-open').click();
  await expect(page.locator('#rightPane').getByText('MedDRA 표준 용어 (0)')).toBeVisible();
  expect(unexpected).toEqual([]);
});

test('reversed dictionary order keeps same-name candidates unconfirmed in the review panel', async ({ page }) => {
  await page.setViewportSize({ width: 920, height: 680 });
  const unexpected = await prepare(page);
  await armMeddra(page, [...AUTOMAP_ROWS].reverse() as typeof MEDDRA_ROWS);
  const doc = automapCase('synth_review_reversed', '합성 반전 순서 리뷰', ['가상식도염']);
  await seedSyntheticCase(page, doc);
  const rightPane = page.locator('#rightPane');
  await rightPane.getByRole('button', { name: '자동 판정' }).click();
  await expect(rightPane.getByText('MedDRA 표준 용어 (2)')).toBeVisible();
  const adr = rightPane.getByRole('region', { name: '이상반응 MedDRA 표준 용어' });
  const rows = adr.locator('tbody tr');
  await expect(rows).toHaveCount(2);
  expect((await rows.nth(0).textContent()) || '').toContain('가상식도염 (10999991)');
  expect((await rows.nth(1).textContent()) || '').toContain('가상식도염 (10999992)');
  await expect(adr.getByRole('button', { name: '확정한 한글 LLT명 (코드) 목록 복사' })).toBeDisabled();
  await expect(adr.getByRole('button', { name: '확정한 MedDRA 표 복사' })).toBeDisabled();
  expect(unexpected).toEqual([]);
});

test('English-only dictionary and unregistered AI code do not produce hospital bulk copy values', async ({ page }, info) => {
  await page.setViewportSize({ width: 920, height: 680 });
  const unexpected = await prepare(page);
  const enOnly = AUTOMAP_ROWS.filter((row) => row.lang === 'en');
  await armMeddra(page, enOnly as typeof MEDDRA_ROWS);
  const enDoc = automapCase('synth_review_en_only', '합성 영문 전용 리뷰', ['Headache']);
  await seedSyntheticCase(page, enDoc);
  const rightPane = page.locator('#rightPane');
  await rightPane.getByRole('button', { name: '자동 판정' }).click();
  await expect(rightPane.getByText('MedDRA 표준 용어 (1)')).toBeVisible();
  const adr = rightPane.getByRole('region', { name: '이상반응 MedDRA 표준 용어' });
  await expect(adr).toContainText('한글명 미등록 (10999993)');
  await expect(adr).toContainText('Headache');
  await expandAllTerms(rightPane);
  await expect(adr.getByRole('button', { name: '10999993 복사 불가 — 공식 한글명 미등록' })).toBeDisabled();
  await expect(adr.getByRole('button', { name: '확정한 한글 LLT명 (코드) 목록 복사' })).toBeDisabled();
  expect((await adr.textContent()) || '').not.toContain('Headache (10999993)');
  await adr.evaluate((element) => {
    const body = element.closest('.right-pane-body') as HTMLElement | null;
    if (body) body.scrollTop += element.getBoundingClientRect().top - body.getBoundingClientRect().top - 8;
  });
  await page.screenshot({ path: info.outputPath('meddra-review-enonly-920.png') });

  const invalid = {
    ...automapCase('synth_review_invalid_code', '합성 미등록 코드 리뷰', ['두통'], '10999990'),
    meddra: [{ ko: '두통', en: '두통', code: '10999990', source: 'auto' as const }],
  };
  await seedSyntheticCase(page, invalid);
  const invalidPane = page.locator('#rightPane');
  await expect(invalidPane.getByText('MedDRA 표준 용어 (1)')).toBeVisible();
  const invalidAdr = invalidPane.getByRole('region', { name: '이상반응 MedDRA 표준 용어' });
  await expect(invalidAdr).toContainText('한글명 미등록 (10999990)');
  await expect(invalidAdr.locator('.meddra-term-summary').getByText('확인 필요')).toBeVisible();
  await expandAllTerms(invalidPane);
  await expect(invalidAdr.getByRole('button', { name: '10999990 복사 불가 — 공식 한글명 미등록' })).toBeDisabled();
  await expect(invalidAdr.getByRole('button', { name: '확정한 한글 LLT명 (코드) 목록 복사' })).toBeDisabled();
  expect((await invalidAdr.textContent()) || '').not.toContain('두통 (10999990)');
  expect(await page.evaluate(() => {
    const raw = localStorage.getItem('adr_browser_case_synth_review_invalid_code');
    const saved = raw ? JSON.parse(raw) : null;
    return saved?.adrRows?.[0]?.meddra ?? null;
  })).toBe('10999990');
  await invalidAdr.evaluate((element) => {
    const body = element.closest('.right-pane-body') as HTMLElement | null;
    if (body) body.scrollTop += element.getBoundingClientRect().top - body.getBoundingClientRect().top - 8;
  });
  await page.screenshot({ path: info.outputPath('meddra-review-unregistered-920.png') });
  expect(unexpected).toEqual([]);
});
