import { expect, test, type Page } from '@playwright/test';
import { prepare } from './support/workspaceHarness';

const POLITE = '검토의견은 존댓말로 쓴다.';
const CONCISE = '검토의견은 간결 보고체로 쓴다.';
const LAB = '간수치 추이를 날짜와 함께 적는다.';

const savedRules = (page: Page): Promise<string[]> => page.evaluate(() => {
  const saved = JSON.parse(localStorage.getItem('adr_note_settings_v1') || '{}');
  return (saved.reportConfig?.customRules ?? []).map((rule: { text: string }) => rule.text);
});
const prompts = (page: Page): Promise<string[]> => page.evaluate(() => (
  (window as unknown as { __browserTestPrompts?: string[] }).__browserTestPrompts ?? []
));

async function openDocument(page: Page) {
  const unexpected = await prepare(page);
  await page.getByTestId('home-new-doc').click();
  await page.locator('[data-asec="detail"] .a4-editor[contenteditable="true"]').fill('합성약 A 투여 후 발진이 발생함.');
  return unexpected;
}

async function send(page: Page, text: string) {
  await page.locator('#chatInput').fill(text);
  await page.getByRole('button', { name: '보내기' }).click();
}

for (const [width, height] of [[1440, 900], [920, 680]] as const) {
  test(`settings ask only about rules that are in use and close a stale question at ${width}×${height}`, async ({ page }, info) => {
    await page.setViewportSize({ width, height });
    const unexpected = await openDocument(page);
    await page.getByRole('button', { name: '평가 방식 · 규칙', exact: true }).first().click();
    const modal = page.locator('#modalReportConfig');
    const input = modal.getByPlaceholder(/검토의견에 WHO-UMC로/);
    const question = modal.getByRole('group', { name: '어긋나는 규칙 확인' });
    const row = (text: string) => modal.locator('.custom-rule-row').filter({ hasText: text });
    const add = async (text: string) => { await input.fill(text); await input.press('Enter'); };

    await add(LAB);
    await add(CONCISE);
    await add(POLITE);
    await expect(question).toContainText(`기존 규칙: ${CONCISE}`);
    expect(await savedRules(page)).toEqual([CONCISE, LAB]);
    await page.screenshot({ path: info.outputPath('rule-question.png') });
    expect(await question.evaluate((element) => element.scrollWidth - element.clientWidth)).toBeLessThanOrEqual(0);
    await question.getByRole('button', { name: '새 규칙 사용' }).click();
    await expect(row(CONCISE)).toContainText('제외됨');

    // 적용 중인 규칙의 표현만 다듬으면 이미 제외된 규칙을 다시 묻지 않는다.
    const reworded = '검토의견은 존댓말로 작성한다.';
    const edit = modal.getByRole('textbox', { name: '작성 규칙 수정' });
    await modal.getByRole('button', { name: `${POLITE} 수정` }).click();
    await edit.fill(reworded);
    await modal.getByRole('button', { name: '규칙 수정 저장' }).click();
    await expect(question).toHaveCount(0);
    await expect.poll(() => savedRules(page)).toEqual([reworded, CONCISE, LAB]);

    // 새로 어긋나게 고치면 묻고, 그대로 다른 규칙을 고치러 가면 질문을 닫는다.
    await modal.getByRole('button', { name: `${LAB} 수정` }).click();
    await edit.fill('검토의견은 보고체로 적는다.');
    await modal.getByRole('button', { name: '규칙 수정 저장' }).click();
    await expect(question).toContainText(`기존 규칙: ${reworded}`);
    await modal.getByRole('button', { name: `${reworded} 수정` }).click();
    await expect(question).toHaveCount(0);
    await expect(edit).toHaveValue(reworded);
    expect(await savedRules(page)).toEqual([reworded, CONCISE, LAB]);
    expect(unexpected).toEqual([]);
  });
}

test('keeping the existing rule in the review step still writes the draft that was asked for', async ({ page }) => {
  const unexpected = await openDocument(page);
  await page.getByRole('button', { name: '② 리뷰' }).click();
  await send(page, '이번 보고서만 간결 보고체로 써줘');
  await expect(page.getByText('이 보고서에 한해 다음 작성부터 적용할게요')).toBeVisible();
  await send(page, '이번 보고서만 존댓말로 쓰고 초안 만들어줘');
  const card = page.getByTestId('chat-rule-confirm-card');
  await expect(card).toContainText('기존 규칙: 간결 보고체로 써줘');
  expect(await prompts(page)).toHaveLength(0);
  await card.getByRole('button', { name: '기존 규칙 유지' }).click();
  await expect.poll(async () => (await prompts(page)).length).toBe(1);
  const [prompt] = await prompts(page);
  expect(prompt).toContain('쓰기 (초안 작성)');
  expect(prompt).toContain('- [case] 간결 보고체로 써줘');
  expect(prompt).not.toContain('- [case] 존댓말로');
  expect(unexpected).toEqual([]);
});

test('cancelling a repeated report rule puts it back where it was', async ({ page }) => {
  const unexpected = await openDocument(page);
  for (const text of ['이번 보고서만 존댓말로 써줘', '이번 보고서만 짧게 써줘', '이번 보고서만 존댓말로 써줘']) await send(page, text);
  const cards = page.getByTestId('chat-rule-applied-card');
  await expect(cards).toHaveCount(3);
  await cards.last().getByRole('button', { name: '규칙 취소하고 답변받기' }).click();
  await expect.poll(async () => (await prompts(page)).length).toBe(1);
  const [prompt] = await prompts(page);
  const order = ['- [case] 존댓말로 써줘', '- [case] 짧게 써줘'].map((line) => prompt.indexOf(line));
  expect(order[0]).toBeGreaterThan(0);
  expect(order[1]).toBeGreaterThan(order[0]);
  expect(unexpected).toEqual([]);
});
