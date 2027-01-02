import { expect, test } from '@playwright/test';
import { dismissIntro, prepare } from './support/workspaceHarness';

test('current-patient instruction stays local while an all-report style request is saved once', async ({ page }, info) => {
  const unexpected = await prepare(page);
  await page.getByTestId('home-new-doc').click();
  const editor = page.locator('[data-asec="detail"] .a4-editor[contenteditable="true"]');
  await editor.fill('합성 기록: 발진 사진과 복약 시간을 확인해야 함.');

  const calls = () => page.evaluate(() => (window as any).__browserTestCalls?.length ?? 0);
  const rules = () => page.evaluate(() => {
    const raw = localStorage.getItem('adr_note_settings_v1');
    const saved = raw ? JSON.parse(raw) : null;
    return saved?.reportConfig?.customRules ?? [];
  });

  // '앞으로'가 붙어도 현재 환자에 대한 기록 지시는 공통 규칙이 아니다.
  await page.locator('#chatInput').fill('이 환자의 발진 사진도 앞으로 기록해줘');
  await page.getByRole('button', { name: '보내기' }).click();
  await expect.poll(calls).toBeGreaterThan(0);
  expect(await rules()).toHaveLength(0);

  // 명시적인 모든 보고서 범위의 문체 변경은 한 번만 실제 설정에 저장된다.
  await page.locator('#chatInput').fill('앞으로 모든 보고서는 존댓말로 해줘');
  await page.getByRole('button', { name: '보내기' }).click();
  await page.getByRole('button', { name: '공통 규칙 저장', exact: true }).click();
  await expect.poll(rules).toHaveLength(1);
  expect(await rules()).toEqual([
    expect.objectContaining({ text: '앞으로 모든 보고서는 존댓말로 해줘', enabled: true }),
  ]);
  expect(unexpected).toEqual([]);
  await page.screenshot({ path: info.outputPath('rule-scope-chat.png') });
});

test('negated all-report scope keeps a report-only rule local and a positive scope promotes it once', async ({ page }, info) => {
  const unexpected = await prepare(page);
  await page.getByTestId('home-new-doc').click();
  const editor = page.locator('[data-asec="detail"] .a4-editor[contenteditable="true"]');
  await editor.fill('합성 기록: 발진 사진과 복약 시간을 확인해야 함.');

  const calls = () => page.evaluate(() => (window as any).__browserTestCalls?.length ?? 0);
  const rules = () => page.evaluate(() => {
    const raw = localStorage.getItem('adr_note_settings_v1');
    const saved = raw ? JSON.parse(raw) : null;
    return saved?.reportConfig?.customRules ?? [];
  });

  // 현재 보고서에만 임시 규칙을 둔다.
  await page.locator('#chatInput').fill('이번 보고서만 짧게 써줘');
  await page.getByRole('button', { name: '보내기' }).click();
  await expect(page.getByText('이 보고서에 한해 다음 작성부터 적용할게요').first()).toBeVisible();

  // 전역 범위를 부정하면 범위 표현이 있어도 보고서 한정 규칙을 승격하지 않는다.
  const callsBeforeNegation = await calls();
  await page.locator('#chatInput').fill('모든 보고서에는 적용하지 말고 이 환자에게만 그렇게 해줘');
  await page.getByRole('button', { name: '보내기' }).click();
  await expect.poll(calls).toBeGreaterThan(callsBeforeNegation);
  expect(await rules()).toHaveLength(0);

  // 부정 표현이 조금 달라도 최종 적용 대상이 현재 환자에게만이면 저장하지 않는다.
  const callsBeforeVariant = await calls();
  await page.locator('#chatInput').fill('모든 보고서에는 적용하지는 말고 이 환자에게만 그렇게 해줘');
  await page.getByRole('button', { name: '보내기' }).click();
  await expect.poll(calls).toBeGreaterThan(callsBeforeVariant);
  expect(await rules()).toHaveLength(0);

  const callsBeforeRuleObject = await calls();
  await page.locator('#chatInput').fill('모든 보고서에는 이 규칙을 적용하지 말고 이 환자에게만 그렇게 해줘');
  await page.getByRole('button', { name: '보내기' }).click();
  await expect.poll(calls).toBeGreaterThan(callsBeforeRuleObject);
  expect(await rules()).toHaveLength(0);

  // 범위와 부정 서술 사이에 부사가 있어도 전역 적용 거부로 본다.
  const callsBeforeAdverb = await calls();
  await page.locator('#chatInput').fill('모든 보고서에는 똑같이 적용하지 말고 이 환자에게만 그렇게 해줘');
  await page.getByRole('button', { name: '보내기' }).click();
  await expect.poll(calls).toBeGreaterThan(callsBeforeAdverb);
  expect(await rules()).toHaveLength(0);

  // 범위·참조·동사가 서로 다른 절에 있으면 합쳐서 승격하지 않는다.
  const callsBeforeSeparateClause = await calls();
  await page.locator('#chatInput').fill('이 환자에게만 그렇게 해줘. 모든 보고서에 적용하라는 뜻은 아니야.');
  await page.getByRole('button', { name: '보내기' }).click();
  await expect.poll(calls).toBeGreaterThan(callsBeforeSeparateClause);
  expect(await rules()).toHaveLength(0);

  // 같은 초기 상태에서 전역 범위를 긍정하면 그 규칙을 정확히 한 번 승격한다.
  await page.locator('#chatInput').fill('앞으로 모든 보고서에도 그렇게 해줘');
  await page.getByRole('button', { name: '보내기' }).click();
  await page.getByRole('button', { name: '공통 규칙 저장', exact: true }).click();
  await expect.poll(rules).toHaveLength(1);
  expect(await rules()).toEqual([
    expect.objectContaining({ text: '짧게 써줘', enabled: true }),
  ]);
  expect(unexpected).toEqual([]);
  await page.screenshot({ path: info.outputPath('rule-promotion-scope-chat.png') });
});

test('negated all-report request stays local while a patient-name exclusion is saved', async ({ page }, info) => {
  const unexpected = await prepare(page);
  await page.getByTestId('home-new-doc').click();
  const editor = page.locator('[data-asec="detail"] .a4-editor[contenteditable="true"]');
  await editor.fill('합성 기록: 발진 사진과 복약 시간을 확인해야 함.');

  const calls = () => page.evaluate(() => (window as any).__browserTestCalls?.length ?? 0);
  const rules = () => page.evaluate(() => {
    const raw = localStorage.getItem('adr_note_settings_v1');
    const saved = raw ? JSON.parse(raw) : null;
    return saved?.reportConfig?.customRules ?? [];
  });

  await page.locator('#chatInput').fill('이번 보고서만 짧게 써줘');
  await page.getByRole('button', { name: '보내기' }).click();
  await expect(page.getByText('이 보고서에 한해 다음 작성부터 적용할게요').first()).toBeVisible();

  // 전역 적용을 거부하는 문장은 공통 규칙을 저장하지 않는다.
  const callsBeforeNegation = await calls();
  await page.locator('#chatInput').fill('모든 보고서에는 적용하지 말고 이 환자에게만 그렇게 해줘');
  await page.getByRole('button', { name: '보내기' }).click();
  await expect.poll(calls).toBeGreaterThan(callsBeforeNegation);
  expect(await rules()).toHaveLength(0);

  // 모든 보고서에 적용할 제외 규칙은 기존 한정 규칙과 별개로 새 전역 규칙 1건이 된다.
  await page.locator('#chatInput').fill('앞으로 모든 보고서에서 환자 이름은 제외해줘');
  await page.getByRole('button', { name: '보내기' }).click();
  await page.getByRole('button', { name: '공통 규칙 저장', exact: true }).click();
  await expect.poll(rules).toHaveLength(1);
  expect(await rules()).toEqual([
    expect.objectContaining({ text: '앞으로 모든 보고서에서 환자 이름은 제외해줘', enabled: true }),
  ]);
  expect(unexpected).toEqual([]);
  await page.screenshot({ path: info.outputPath('rule-exclusion-scope-chat.png') });
});

test('a duplicate-sentence exclusion is saved as a new global rule beside a report-only rule', async ({ page }, info) => {
  const unexpected = await prepare(page);
  await page.getByTestId('home-new-doc').click();
  const editor = page.locator('[data-asec="detail"] .a4-editor[contenteditable="true"]');
  await editor.fill('합성 기록: 발진 사진과 복약 시간을 확인해야 함.');

  const rules = () => page.evaluate(() => {
    const raw = localStorage.getItem('adr_note_settings_v1');
    const saved = raw ? JSON.parse(raw) : null;
    return saved?.reportConfig?.customRules ?? [];
  });

  await page.locator('#chatInput').fill('이번 보고서만 짧게 써줘');
  await page.getByRole('button', { name: '보내기' }).click();
  await expect(page.getByText('이 보고서에 한해 다음 작성부터 적용할게요').first()).toBeVisible();

  await page.locator('#chatInput').fill('앞으로 모든 보고서에서 중복 문장은 제외해줘');
  await page.getByRole('button', { name: '보내기' }).click();
  await page.getByRole('button', { name: '공통 규칙 저장', exact: true }).click();
  await expect.poll(rules).toHaveLength(1);
  expect(await rules()).toEqual([
    expect.objectContaining({ text: '앞으로 모든 보고서에서 중복 문장은 제외해줘', enabled: true }),
  ]);
  expect(unexpected).toEqual([]);
  await page.screenshot({ path: info.outputPath('rule-duplicate-exclusion-chat.png') });
});

test('new global rules keep same-scope clauses and drop current-patient clauses', async ({ page }, info) => {
  const unexpected = await prepare(page);
  const rules = () => page.evaluate(() => {
    const raw = localStorage.getItem('adr_note_settings_v1');
    const saved = raw ? JSON.parse(raw) : null;
    return saved?.reportConfig?.customRules ?? [];
  });

  const cases = [
    {
      phrase: '앞으로 모든 보고서는 존댓말로 작성해줘. 앞으로 모든 보고서에서 환자 이름은 제외해줘.',
      expected: '앞으로 모든 보고서는 존댓말로 작성해줘. 앞으로 모든 보고서에서 환자 이름은 제외해줘.',
    },
    {
      phrase: '앞으로 모든 보고서에서 환자 이름은 쓰지 말고 등록번호도 제외해줘.',
      expected: '앞으로 모든 보고서에서 환자 이름은 쓰지 말고 등록번호도 제외해줘.',
    },
    {
      phrase: '앞으로 모든 보고서에서 환자 이름은 쓰지 말고 이 환자의 발진 사진은 이번에만 첨부해줘.',
      expected: '앞으로 모든 보고서에서 환자 이름은 쓰지 말고',
    },
    {
      phrase: '이 환자에게만 합성약 B 복용 여부를 기록해줘. 앞으로 모든 보고서는 존댓말로 작성해줘.',
      expected: '앞으로 모든 보고서는 존댓말로 작성해줘.',
    },
    {
      phrase: '앞으로 모든 보고서는 존댓말로 작성해줘. 이 환자에게만 합성약 B 복용 여부를 기록해줘.',
      expected: '앞으로 모든 보고서는 존댓말로 작성해줘.',
    },
  ];

  for (const [index, testCase] of cases.entries()) {
    if (index > 0) {
      await page.evaluate(() => {
        localStorage.clear();
        sessionStorage.clear();
      });
      await page.reload();
      await expect(page.getByTestId('home-new-doc')).toBeVisible();
      await dismissIntro(page);
    }

    await page.getByTestId('home-new-doc').click();
    const editor = page.locator('[data-asec="detail"] .a4-editor[contenteditable="true"]');
    await editor.fill('합성 기록: 발진 사진과 복약 시간을 확인해야 함.');

    await page.locator('#chatInput').fill('이번 보고서만 짧게 써줘');
    await page.getByRole('button', { name: '보내기' }).click();
    await expect(page.getByText('이 보고서에 한해 다음 작성부터 적용할게요').first()).toBeVisible();

    await page.locator('#chatInput').fill(testCase.phrase);
    await page.getByRole('button', { name: '보내기' }).click();
    await page.getByRole('button', { name: '공통 규칙 저장', exact: true }).click();
    await expect.poll(rules).toHaveLength(1);
    expect(await rules()).toEqual([
      expect.objectContaining({ text: testCase.expected, enabled: true }),
    ]);
  }

  expect(unexpected).toEqual([]);
  await page.screenshot({ path: info.outputPath('rule-clause-scope-chat.png') });
});

test('one-time style requests leave common rules unchanged', async ({ page }, info) => {
  const unexpected = await prepare(page);
  await page.getByTestId('home-new-doc').click();
  const editor = page.locator('[data-asec="detail"] .a4-editor[contenteditable="true"]');
  await editor.fill('합성 기록: 발진 사진과 복약 시간을 확인해야 함.');

  const calls = () => page.evaluate(() => (window as any).__browserTestCalls?.length ?? 0);
  const rules = () => page.evaluate(() => {
    const raw = localStorage.getItem('adr_note_settings_v1');
    const saved = raw ? JSON.parse(raw) : null;
    return saved?.reportConfig?.customRules ?? [];
  });

  for (const phrase of ['이번에만 존댓말로 써줘.', '이번 요청에만 존댓말로 써줘.']) {
    const callsBefore = await calls();
    await page.locator('#chatInput').fill(phrase);
    await page.getByRole('button', { name: '보내기' }).click();
    await expect.poll(calls).toBeGreaterThan(callsBefore);
    expect(await rules()).toHaveLength(0);
  }

  await page.locator('#chatInput').fill('앞으로 모든 보고서는 존댓말로 작성해줘.');
  await page.getByRole('button', { name: '보내기' }).click();
  await page.getByRole('button', { name: '공통 규칙 저장', exact: true }).click();
  await expect.poll(rules).toHaveLength(1);
  expect(await rules()).toEqual([
    expect.objectContaining({ text: '앞으로 모든 보고서는 존댓말로 작성해줘.', enabled: true }),
  ]);
  expect(unexpected).toEqual([]);
  await page.screenshot({ path: info.outputPath('one-time-style-rules-chat.png') });
});

test('advice is answered directly and explicit rules still support answering without saving', async ({ page }, info) => {
  const unexpected = await prepare(page);
  await page.getByTestId('home-new-doc').click();
  await page.locator('[data-asec="detail"] .a4-editor[contenteditable="true"]').fill('합성 기록: 발진 발생.');
  const calls = () => page.evaluate(() => (window as any).__browserTestCalls?.length ?? 0);
  const ask = async (text: string) => {
    await page.locator('#chatInput').fill(text);
    await page.getByRole('button', { name: '보내기' }).click();
  };

  // 지침·존댓말 같은 낱말이 든 평범한 요청은 규칙 카드로 가로채지 않는다.
  const beforeWork = await calls();
  await ask('식약처 지침 기준으로 존댓말 규칙이 맞는지 설명해줘');
  await expect.poll(calls).toBeGreaterThan(beforeWork);
  await expect(page.getByTestId('chat-rule-confirm-card')).toHaveCount(0);

  for (const text of [
    '앞으로 모든 보고서에 존댓말을 쓰면 어때 보여',
    '이 보고서에서만 약어를 금지하면 뭐가 달라지는지 설명해줘',
  ]) {
    const count = await calls();
    await ask(text);
    await expect.poll(calls).toBe(count + 1);
    await expect(page.getByTestId('chat-rule-confirm-card')).toHaveCount(0);
    await expect(page.getByTestId('chat-rule-applied-card')).toHaveCount(0);
  }

  await ask('앞으로 모든 보고서에 존댓말을 적용해줘');
  await expect(page.getByTestId('chat-rule-confirm-card')).toBeVisible();
  await page.screenshot({ path: info.outputPath('rule-card.png') });
  const beforeGlobal = await calls();
  await page.getByRole('button', { name: '저장하지 않고 답변받기', exact: true }).click();
  await expect.poll(calls).toBeGreaterThan(beforeGlobal);

  await ask('이 보고서에서만 약어를 금지해줘');
  await expect(page.getByTestId('chat-rule-applied-card')).toBeVisible();
  await page.screenshot({ path: info.outputPath('rule-applied.png') });
  const beforeReport = await calls();
  await page.getByRole('button', { name: '규칙 취소하고 답변받기', exact: true }).click();
  await expect.poll(calls).toBeGreaterThan(beforeReport);

  expect(await page.evaluate(() => JSON.parse(localStorage.getItem('adr_note_settings_v1') ?? '{}').reportConfig?.customRules ?? [])).toHaveLength(0);
  expect(unexpected).toEqual([]);
});
