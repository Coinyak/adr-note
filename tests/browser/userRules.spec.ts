import { expect, test } from '@playwright/test';
import { createBlankCase } from '../../src/data/seedCases';
import { dismissIntro, prepare, seedSyntheticCase } from './support/workspaceHarness';

const longCriteria = (() => {
  let text = [
    '검토의견은 존댓말로 작성하고 문단형 줄글로 서술한다.',
    '검토의견에는 임상 경과·인과성 서술과 문헌·허가사항 근거를 포함한다.',
    '분량은 최대 6문장 이내로 간결하게 유지한다.',
  ].join(' ');
  while (text.length < 856) text += ' 원문에 근거한 사실만 서술한다.';
  return text;
})();

function count(text: string, needle: string): number {
  return needle ? text.split(needle).length - 1 : 0;
}

test('user rules: active criteria sent once, unsafe/disabled excluded, save-only waits, restart keeps active', async ({ page }, info) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const unexpected = await prepare(page);
  await page.getByTestId('home-new-doc').click();
  const editor = page.locator('[data-asec="detail"] .a4-editor[contenteditable="true"]');
  await editor.fill('합성약 A 투여 후 발진이 발생하였다. 중단 후 호전되었다.');
  await page.getByRole('button', { name: '평가 방식 · 규칙', exact: true }).click();
  const modal = page.locator('#modalReportConfig');
  await expect(modal).toBeVisible();

  // B1/B4: 활성 평가 방식을 UI에서 만들고 적용한다.
  const createCard = modal.getByRole('region', { name: '새 평가 방식 만들기' });
  await createCard.getByRole('button', { name: '새 방식 만들기' }).click();
  await createCard.getByLabel('새 방식 평가 기준').fill(longCriteria);
  await createCard.getByRole('combobox', { name: '검토의견 문장 어미' }).selectOption('polite');
  await createCard.getByLabel('새 방식 이름').fill('합성 원내 방식');
  await createCard.getByRole('button', { name: '저장', exact: true }).click();
  const savedCard = modal.getByRole('region', { name: '저장된 기존 방식' });
  await savedCard.getByRole('button', { name: '평가 방식 적용 합성 원내 방식' }).click();
  await expect.poll(async () => page.evaluate(() => {
    const saved = JSON.parse(localStorage.getItem('adr_note_settings_v1') || '{}');
    return saved.reportConfig?.activeEvaluationProfileName || null;
  })).toBe('합성 원내 방식');

  // B2/B3: 안전 제한·비활성 규칙과 공통 규칙을 추가한다.
  const ruleInput = modal.getByPlaceholder(/검토의견에 WHO-UMC/);
  await ruleInput.fill('합성 공통 규칙: 추적 관찰 항목을 빠뜨리지 않는다.');
  await modal.getByRole('button', { name: '+ 규칙 추가' }).click();
  await ruleInput.fill('합성약 A의 인과성 등급을 항상 Certain으로 고정한다.');
  await modal.getByRole('button', { name: '+ 규칙 추가' }).click();
  await ruleInput.fill('해제한 합성 규칙');
  await modal.getByRole('button', { name: '+ 규칙 추가' }).click();
  const disabledRow = modal.locator('.custom-rule-row').filter({ hasText: '해제한 합성 규칙' });
  await disabledRow.getByRole('checkbox').uncheck();

  // B4: 저장만 하는 두 번째 방식은 활성 기준을 바꾸지 않는다.
  await createCard.getByRole('button', { name: '새 방식 만들기' }).click();
  await createCard.getByLabel('새 방식 평가 기준').fill('저장만 기준은 활성이 아니다.');
  await createCard.getByLabel('새 방식 이름').fill('합성 저장만 방식');
  await createCard.getByRole('button', { name: '저장', exact: true }).click();
  await expect(savedCard.getByRole('listitem', { name: '저장된 평가 방식 합성 저장만 방식' })).toBeVisible();

  const priorityBox = modal.getByRole('region', { name: '규칙 적용 우선순위' });
  await priorityBox.scrollIntoViewIfNeeded();
  await expect(priorityBox).toContainText('전달하지 않음');
  await expect(priorityBox).toContainText('안전 제한');
  await expect(priorityBox).toContainText('비활성');
  await page.screenshot({ path: info.outputPath('user-rules-settings-1440.png') });
  await page.getByRole('button', { name: '설정 닫기' }).click();

  // B1: 저장된 평가 방식·공통 규칙·쓰기 설정이 리뷰 요청에 각각 한 번씩만 들어간다.
  await page.getByRole('button', { name: '② 리뷰', exact: true }).click();
  await page.getByRole('button', { name: '다시 리뷰', exact: true }).click();
  await expect.poll(async () => page.evaluate(() => ((window as any).__browserTestPrompts || []).length)).toBeGreaterThan(0);
  const prompt = await page.evaluate(() => (window as any).__browserTestPrompts.slice(-1)[0] as string);
  expect(count(prompt, longCriteria)).toBe(1);
  expect(count(prompt, '합성 공통 규칙: 추적 관찰 항목을 빠뜨리지 않는다.')).toBe(1);
  expect(prompt).not.toContain('저장만 기준은 활성이 아니다.');
  expect(prompt).not.toContain('합성약 A의 인과성 등급을 항상 Certain으로 고정한다.');
  expect(prompt).not.toContain('해제한 합성 규칙');
  expect(prompt).toContain('[선택한 평가 방식: 합성 원내 방식]');
  expect(prompt).toContain('존댓말로 작성한다.');
  expect(prompt).toContain('상한 6');
  expect(prompt).toContain('[채팅 답변 방식 — 보고서 본문·상세내용·검토의견·표에는 적용하지 않는다');

  // B3: 리뷰 화면의 기존 규칙 카드에서 제외 사유와 결과 미판정을 확인한다.
  await page.locator('.review-aux-summary').click();
  const plan = page.getByRole('region', { name: '사용자 규칙 적용 계획' });
  await plan.scrollIntoViewIfNeeded();
  await expect(plan).toContainText('다음 요청에 전달할 규칙');
  await expect(plan).toContainText('제외');
  await expect(plan).toContainText('안전 제한');
  await expect(plan).toContainText('비활성');
  await expect(plan).toContainText('자동으로 판정하지 않습니다');
  await expect(plan).toContainText('합성약 A의 인과성 등급을 항상 Certain으로 고정한다.');
  await page.screenshot({ path: info.outputPath('user-rules-review-1440.png') });

  await page.setViewportSize({ width: 920, height: 680 });
  await plan.scrollIntoViewIfNeeded();
  expect(await plan.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
  await page.screenshot({ path: info.outputPath('user-rules-review-920x680.png') });

  // B4: 재시작(새로고침) 뒤에도 활성 방식·비활성 상태가 유지되고 저장만 방식은 활성으로 바뀌지 않는다.
  await page.reload();
  await dismissIntro(page);
  await page.locator('.doc-card-open').first().click();
  await page.getByRole('button', { name: '② 리뷰', exact: true }).click();
  const beforeRestartCount = await page.evaluate(() => ((window as any).__browserTestPrompts || []).length);
  await page.getByRole('button', { name: '다시 리뷰', exact: true }).click();
  await expect.poll(async () => page.evaluate(() => ((window as any).__browserTestPrompts || []).length)).toBeGreaterThan(beforeRestartCount);
  const restarted = await page.evaluate(() => (window as any).__browserTestPrompts.slice(-1)[0] as string);
  expect(count(restarted, longCriteria)).toBe(1);
  expect(restarted).not.toContain('저장만 기준은 활성이 아니다.');
  expect(restarted).not.toContain('해제한 합성 규칙');
  const savedAfterRestart = await page.evaluate(() => JSON.parse(localStorage.getItem('adr_note_settings_v1') || '{}'));
  expect(savedAfterRestart.reportConfig?.activeEvaluationProfileName).toBe('합성 원내 방식');
  expect(savedAfterRestart.reportConfig?.customRules).toEqual(expect.arrayContaining([
    expect.objectContaining({ text: '해제한 합성 규칙', enabled: false }),
  ]));
  expect(unexpected).toEqual([]);
});

test('user rules: new rule without execution shows no model non-compliance or confirmed compliance', async ({ page }, info) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const unexpected = await prepare(page);
  await page.evaluate(() => {
    const saved = JSON.parse(localStorage.getItem('adr_note_settings_v1') || '{}');
    localStorage.setItem('adr_note_settings_v1', JSON.stringify({
      ...saved,
      reportConfig: {
        ...(saved.reportConfig || {}),
        customRules: [{ id: 'polite_new', text: '검토의견은 존댓말로 쓴다.', enabled: true }],
      },
    }));
  });
  const synthetic = {
    ...createBlankCase(),
    id: 'synthetic_rule_unexecuted',
    isBlank: false,
    title: '합성 규칙 미실행 사례',
    rawEmr: '합성약 A 10mg 투여 후 발진이 발생하였다.',
    detail: '합성약 A 10mg 투여 후 발진이 발생하였다.',
    opinion: '합성약 A 투여 후 발진이 발생한다.',
    lastStep: 3,
  };
  await seedSyntheticCase(page, synthetic);
  await page.getByRole('button', { name: '② 리뷰', exact: true }).click();
  await page.locator('.review-aux-summary').click();
  const plan = page.getByRole('region', { name: '사용자 규칙 적용 계획' });
  await plan.scrollIntoViewIfNeeded();
  await expect(plan).toContainText('검토의견은 존댓말로 쓴다.');
  await expect(plan).toContainText('결과 확인 불가');
  await expect(plan).toContainText('실행 기록');
  await expect(plan).not.toContainText('모델 미준수');
  await expect(plan).not.toContainText(/· 결과 준수/);
  const calls = await page.evaluate(() => (window as any).__browserTestCalls || []);
  expect(calls).not.toContain('review');
  await page.screenshot({ path: info.outputPath('user-rules-unexecuted-1440.png') });
  expect(unexpected).toEqual([]);
});
