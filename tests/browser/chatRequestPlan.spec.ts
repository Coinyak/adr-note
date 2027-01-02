import { test, expect } from '@playwright/test';
import { prepare, seedSyntheticCase } from './support/workspaceHarness';
import { createBlankCase } from '../../src/data/seedCases';

const before = '합성본문표지 2026-09-15 투약을 시작했고 2026-09-17 발진이 시작됐다.';
const after = '모의 응답에 의해 변경된 본문';
const words = ['Rash', 'Vertigo', 'Nausea', 'Headache', 'Dizziness', 'Acute bronchitis'];
const rows = words.flatMap((term, i) => {
  const code = String(10990001 + i);
  return ['en', 'ko'].map((lang) => ({
    term: lang === 'en' ? term : '합성용어' + i, code, currency: 'Y', ptCode: code, lang,
  }));
});

for (const width of [1440, 920]) {
  test('연속 조회와 규칙 승인, 문서 참조와 변경 권한 · ' + width, async ({ page }, info) => {
    test.setTimeout(150_000);
    await page.setViewportSize({ width, height: width === 1440 ? 900 : 680 });
    const unexpected = await prepare(page);
    const report = {
      ...createBlankCase(), id: 'synth_chat_plan', title: '합성문서표지', shortLabel: '합성문서표지',
      isBlank: false, dateSort: '2026-09-17', detail: before, opinion: '합성의견표지', dx: '합성진단표지',
      adrRows: [{ term: '발진', startDate: '2026-09-17', endDate: '', timeNote: '', outcome: '', action: '', sae: '', meddra: '' }],
    };
    await seedSyntheticCase(page, report);
    await page.evaluate(({ after, rows }) => {
      Object.assign(window, {
        __browserTestReviewUpdate: { detail: after }, __browserTestPrompts: [],
        __browserTestCalls: [], __browserMeddraRows: rows, __browserMeddraSearches: [],
      });
    }, { after, rows });
    const editor = page.locator('[data-asec="detail"] .a4-editor[contenteditable="true"]');
    const replies = page.locator('.chat-messages .msg.ai');
    const draft = page.locator('#chatInput');
    const submit = async () => {
      const old = await replies.count();
      await page.getByRole('button', { name: '보내기', exact: true }).click();
      await expect(replies).toHaveCount(old + 1, { timeout: 15_000 });
      return replies.last();
    };
    const send = async (text: string) => {
      await draft.fill(text);
      return submit();
    };
    const prompts = () => page.evaluate(() =>
      (window as unknown as { __browserTestPrompts: string[] }).__browserTestPrompts);
    await expect(editor).toContainText('합성본문표지');
    await page.locator('.mode-seg-ask').click();
    for (const [text, count] of [
      ['Rash\nVertigo\n메드라 코드좀', 2],
      ['Nausea, Headache, Acute bronchitis, Dizziness\n\n이거 메드라좀', 4],
    ] as const) {
      const reply = await send(text);
      await expect(reply.getByTestId('meddra-chat-result').locator('tbody tr')).toHaveCount(count);
      await expect(reply.getByRole('button', { name: '확정한 MedDRA 표 복사' })).toBeVisible();
    }
    await page.screenshot({ path: info.outputPath('lookup.png') });
    await expect(await send('규칙 알려줘')).toContainText('규칙');
    await expect(replies.last().getByTestId('meddra-chat-result')).toHaveCount(0);
    await expect(await send('이 보고서에서 발현일이 언제인지 확인해줘')).toContainText('2026-09-17');
    expect(await prompts()).toHaveLength(0);
    await send('아스피린의 흔한 부작용은 뭐야?');
    expect((await prompts()).at(-1)).not.toContain('합성문서표지');
    await draft.fill('언제 시작했어?');
    await page.getByRole('button', { name: '현재 보고서 참고', exact: true }).click();
    await submit();
    expect((await prompts()).at(-1)).toContain('합성본문표지');
    await send('이번 보고서에서 발진이 언제 시작됐어?');
    expect((await prompts()).at(-1)).toContain('합성의견표지');

    const compound = '앞으로 모든 보고서는 존댓말로 쓰고 발진이 언제 시작됐는지 알려줘';
    await draft.fill(compound);
    await page.getByRole('button', { name: '실행으로 전환' }).click();
    await expect(draft).toHaveText(compound);
    await page.locator('.scope-pill').filter({ hasText: '쓰기' }).click();
    await send('앞으로 모든 보고서에 존댓말을 적용하면 어떤 장단점이 있어?');
    await expect(editor).toContainText('합성본문표지');
    await expect(editor).not.toContainText(after);
    await send(compound);
    const card = page.getByTestId('chat-rule-confirm-card');
    await expect(card).toContainText('저장 후 이어서 처리');
    await expect(card).not.toContainText(compound);
    await expect(page.locator('.chat-pane > .chat-head')).toBeInViewport();
    await expect(card.getByRole('button', { name: '공통 규칙 저장', exact: true })).toBeInViewport();
    await page.screenshot({ path: info.outputPath('rule.png') });
    const calls = (await prompts()).length;
    await page.getByRole('button', { name: '공통 규칙 저장', exact: true }).click();
    await expect.poll(async () => (await prompts()).length).toBe(calls + 1);
    await expect(editor).toContainText('합성본문표지');
    expect(unexpected).toEqual([]);
  });
}
