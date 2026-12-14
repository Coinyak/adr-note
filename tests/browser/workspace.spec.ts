import { expect, test, type Page, type Locator } from '@playwright/test';
import { createBlankCase } from '../../src/data/seedCases';

const original = '합성 사례: 가상약 A 투여 후 약물 보류. 추적보고 확인.';
const corrected = original.replace('추적보고', '추적 보고');

async function dismissIntro(page: Page) {
  const arrival = page.locator('#arrival');
  if (await arrival.isVisible().catch(() => false)) {
    await arrival.click({ timeout: 2000 }).catch(() => {});
  }
  await expect(arrival).toBeHidden();
}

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
    if (url.pathname.includes('/src/services/tauri/ai.ts') || url.pathname.includes('/src/services/tauri/save.ts')) {
      const response = await route.fetch();
      let body = await response.text();
      const marker = 'if (!isTauriEnv()) return { ok: false, offlinePreview: true };';
      const isAi = url.pathname.includes('/src/services/tauri/ai.ts');
      const loadMarker = /if \(!isTauriEnv\(\)\) return null;\s*\n\s*return tauriInvoke(?:<[^>]*>)?\(['"]load_cases_cmd['"]\);/;
      const saveMarker = /export async function saveCaseSafe\([^)]*\)\s*\{\s*\n\s*if \(!isTauriEnv\(\)\) return;/;
      if (isAi && !body.includes(marker)) {
        throw new Error('Tauri bridge fallback changed; update the synthetic boundary fixture');
      }
      if (!isAi && (!loadMarker.test(body) || !saveMarker.test(body))) {
        throw new Error('Tauri save fallback changed; update the synthetic boundary fixture');
      }
      const replacement = `if (!isTauriEnv()) {
        const longTextRule = /adr-rule-extraction|긴 글/.test(params.systemPrompt || '');
        window.__browserTestCalls = [...(window.__browserTestCalls || []), longTextRule ? 'rule-extract' : window.__browserTestWriting ? 'writing' : params.proofread ? 'proofread' : 'review'];
        if (longTextRule) {
          const ruleReply = '\`\`\`adr-rule-extraction\\n' + JSON.stringify({
            criteria: [
              { rule: '중단 후 호전 여부가 확인되지 않으면 인과성 등급을 임의로 올리지 않고 미상으로 표시합니다.', rationale: '합성 안전 기준' },
              { rule: '합성약 X는 항상 Probable로 고정 판정한다.', rationale: '합성 금지 예시' },
            ],
            style: [
              { rule: '검토의견의 마지막 문장은 "평가합니다."로 끝냅니다.', rationale: '합성 문체 기준' },
            ],
            ending: 'polite',
          }) + '\\n\`\`\`';
          return { ok: true, data: { reply: ruleReply, providerUsed: 'synthetic', phiMasked: true } };
        }
        const update = window.__browserTestEdits
          ? { edits: [
              { orig: '추적보고', sugg: '추적 보고', type: 'spell', desc: '띄어쓰기 1' },
              { orig: '확인후', sugg: '확인 후', type: 'spell', desc: '띄어쓰기 2' },
              { orig: '평가안됨', sugg: '평가 안 됨', type: 'spell', desc: '띄어쓰기 3' },
            ] }
          : window.__browserTestWriting ? { detail: '가상약 투여 후 발진을 기록했으며 추적 중이다.' } : params.proofread
            ? { edits: [{ orig: '추적보고', sugg: '추적 보고', type: 'spell', desc: '띄어쓰기' }] }
            : { detail: '리뷰가 본문을 덮어쓰면 안 됨', opinion: '합성 검토의견' };
        return { ok: true, data: { reply: '\`\`\`adr-update\\n' + JSON.stringify(update) + '\\n\`\`\`', providerUsed: 'synthetic', phiMasked: true } };
      }`;
      const loadReplacement = `if (!isTauriEnv()) {
        return Object.keys(window.localStorage)
          .filter((key) => key.startsWith('adr_browser_case_'))
          .map((key) => window.localStorage.getItem(key))
          .filter(Boolean);
      }
      return tauriInvoke("load_cases_cmd");`;
      const saveReplacement = `export async function saveCaseSafe(id, title, updatedAt, payloadJson) {
  if (!isTauriEnv()) { window.localStorage.setItem('adr_browser_case_' + id, payloadJson); return; }`;
      body = isAi
        ? body.replace(marker, replacement)
        : body.replace(loadMarker, loadReplacement).replace(saveMarker, saveReplacement);
      return route.fulfill({ response, body });
    }
    return route.continue();
  });
  await page.addInitScript(() => {
    if (sessionStorage.getItem('adr_browser_seeded')) return;
    localStorage.clear();
    localStorage.setItem('adr_note_settings_v1', JSON.stringify({ onboardingDone: true }));
    sessionStorage.setItem('adr_browser_seeded', '1');
  });
  await page.goto('/');
  await expect(page.getByTestId('home-new-doc')).toBeVisible();
  await dismissIntro(page);
  return unexpected;
}

async function seedSyntheticCase(page: Page, payload: ReturnType<typeof createBlankCase>) {
  await page.evaluate((value) => {
    localStorage.setItem(`adr_browser_case_${value.id}`, JSON.stringify(value));
  }, payload);
  await page.reload();
  await expect(page.getByTestId('home-library')).toBeVisible();
  await dismissIntro(page);
  await page.locator('.doc-card').filter({ hasText: payload.title }).locator('.doc-card-open').click();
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
  await inline.dblclick({ position: { x: 14, y: 12 } });
  await expect(editor).toBeVisible();
  await expect(editor).toBeFocused();
  await editor.blur();
  await expect(inline).toBeVisible();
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


test('920×680 keeps the review CTA and chat column inside the viewport', async ({ page }, info) => {
  await page.setViewportSize({ width: 920, height: 680 });
  const unexpected = await prepare(page);
  await page.getByTestId('home-new-doc').click();
  await page.getByRole('button', { name: '② 첨삭', exact: true }).click();
  const reviewCta = page.getByRole('button', { name: '리뷰로 →', exact: true });
  await expect(reviewCta).toBeVisible();
  await insideViewport(reviewCta);
  await insideViewport(page.locator('#chatPane'));
  const scope = page.getByRole('group', { name: '채팅 실행 모드' });
  expect(await scope.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
  await insideViewport(scope.getByRole('button', { name: '리뷰까지 한 번에' }));
  await insideViewport(page.locator('#rightPane'));
  await page.screenshot({ path: info.outputPath('workspace-920x680.png') });
  expect(unexpected).toEqual([]);
});

test('AI writing preview requires acceptance and blocks stale drafts', async ({ page }, info) => {
  const unexpected = await prepare(page);
  await page.evaluate(() => { (window as any).__browserTestWriting = true; });
  await page.getByTestId('home-new-doc').click();
  const editor = page.locator('[data-asec="detail"] .a4-editor[contenteditable="true"]');
  const source = '가상약을 투여한 뒤 발진을 기록했다.';
  const draft = '가상약 투여 후 발진을 기록했으며 추적 중이다.';
  await editor.fill(source);
  await page.getByRole('button', { name: 'AI 작성', exact: true }).click();
  const writing = page.getByRole('region', { name: 'AI 작성' });
  expect(await page.evaluate(() => (window as any).__browserTestCalls ?? [])).toEqual([]);
  await writing.getByRole('button', { name: '초안 만들기' }).click();
  await expect(writing.getByText(draft)).toBeVisible();
  await expect(editor).toHaveText(source);
  await page.screenshot({ path: info.outputPath('writing-preview.png') });
  await writing.getByRole('button', { name: '본문에 적용' }).click();
  await expect(editor).toHaveText(draft);
  await page.getByRole('button', { name: 'AI 작성', exact: true }).click();
  await writing.getByRole('button', { name: '초안 만들기' }).click();
  await expect(writing.getByText(draft)).toBeVisible();
  await editor.fill('사용자가 새로 수정한 합성 본문');
  await expect(writing.getByRole('button', { name: '본문에 적용' })).toBeDisabled();
  await expect(writing.getByRole('status')).toHaveText('본문이 바뀌었습니다. 초안을 다시 만들어 주세요.');
  await expect(editor).toHaveText('사용자가 새로 수정한 합성 본문');
  expect(await page.evaluate(() => (window as any).__browserTestCalls)).toEqual(['writing', 'writing']);
  expect(unexpected).toEqual([]);
});

test('saved synthetic document reopens after a reload', async ({ page }, info) => {
  const unexpected = await prepare(page);
  await page.getByTestId('home-new-doc').click();
  const editor = page.locator('[data-asec="detail"] .a4-editor[contenteditable="true"]');
  const text = '합성 저장 복구: 가상약 A 투여 후 발진 기록.';
  await editor.fill(text);
  await page.waitForFunction(() => Object.keys(localStorage).some((key) => key.startsWith('adr_browser_case_')));
  await page.screenshot({ path: info.outputPath('save-before-reload.png') });
  await page.reload();
  await expect(page.getByTestId('home-library')).toBeVisible();
  await dismissIntro(page);
  const card = page.locator('.doc-card').filter({ hasText: text });
  await expect(card).toBeVisible();
  await card.locator('.doc-card-open').click();
  await expect(page.locator('[data-asec="detail"] .a4-editor[contenteditable="true"]')).toHaveText(text);
  await page.screenshot({ path: info.outputPath('save-restored-after-reload.png') });
  expect(unexpected).toEqual([]);
});

test('chat proposal cards keep their target and undo the applied edit', async ({ page }, info) => {
  const unexpected = await prepare(page);
  await page.evaluate(() => { (window as any).__browserTestEdits = true; });
  await page.getByTestId('home-new-doc').click();
  const editor = page.locator('[data-asec="detail"] .a4-editor[contenteditable="true"]');
  const original = '합성 기록: 추적보고 및 확인후 평가안됨.';
  const afterFirst = '합성 기록: 추적 보고 및 확인후 평가안됨.';
  await editor.fill(original);
  await page.getByRole('button', { name: '첨삭까지', exact: true }).click();
  await page.locator('#chatInput').fill('합성 첨삭 제안 만들어줘.');
  await page.getByRole('button', { name: '보내기' }).click();
  const cards = page.getByRole('region', { name: '생성된 제안 카드' });
  const applyFirst = cards.getByRole('button', { name: '제안 1 적용: 추적보고 → 추적 보고' });
  await expect(applyFirst).toBeVisible();
  await page.screenshot({ path: info.outputPath('chat-proposal-preview.png') });
  await applyFirst.click();
  await expect(applyFirst).toBeDisabled();
  await page.getByRole('button', { name: '② 첨삭', exact: true }).click();
  await expect(editor).toHaveText(afterFirst);
  await page.screenshot({ path: info.outputPath('chat-proposal-applied.png') });
  await page.locator('#chatInput').fill('두 번째 것만 적용해줘.');
  await page.getByRole('button', { name: '보내기' }).click();
  await expect(editor).toHaveText(/확인 후/);
  await page.getByRole('button', { name: '되돌리기' }).last().click();
  await expect(editor).toHaveText(afterFirst);
  await page.screenshot({ path: info.outputPath('chat-proposal-undone.png') });
  expect(unexpected).toEqual([]);
});

test('long text rule extraction stays editable and saves criteria plus style rules at 920×680', async ({ page }, info) => {
  await page.setViewportSize({ width: 920, height: 680 });
  const unexpected = await prepare(page);
  await page.getByTestId('home-new-doc').click();
  await page.getByRole('button', { name: '평가 방식 · 규칙', exact: true }).click();

  const modal = page.locator('#modalReportConfig');
  await expect(modal).toBeVisible();
  await modal.getByRole('button', { name: '새 방식 만들기' }).click();

  const existingCriteria = '기존 기준: 병용약 감별을 먼저 확인합니다.';
  const editedRule = '수정한 판정 원칙: 중단 후 호전 여부가 확인되지 않으면 미상으로 표시합니다.';
  const styleRule = '검토의견의 마지막 문장은 "평가합니다."로 끝냅니다.';
  await modal.getByLabel('새 방식 평가 기준').fill(existingCriteria);
  await modal.getByLabel('규칙 후보를 뽑을 긴 글').fill(
    '합성 긴 글: ' + '중단 후 호전 여부가 확인되지 않으면 미상으로 표시하고 마지막 문장은 평가합니다.로 끝냅니다. '.repeat(4),
  );
  await modal.getByRole('button', { name: 'AI로 규칙 후보 추출' }).click();

  const candidates = modal.getByRole('group', { name: '추출된 규칙 후보 목록' });
  await expect(candidates).toBeVisible();
  await expect(modal.locator('p[role="status"]').filter({ hasText: '안전 기준' })).toContainText(
    '안전 기준(등급 고정·개인정보·날짜 포함)으로 1건 제외됨',
  );
  const firstCheckbox = modal.getByRole('checkbox', { name: /후보 선택 판정 원칙 1/ });
  await expect(firstCheckbox).toBeChecked();
  await firstCheckbox.uncheck();
  await expect(firstCheckbox).not.toBeChecked();
  await firstCheckbox.check();
  const firstRule = modal.getByLabel('규칙 후보 내용 1');
  await firstRule.fill(editedRule);

  const fillButton = modal.getByRole('button', { name: '선택한 후보 채우기' });
  const scrollable = await modal.locator('.modal-body').evaluate((el) => el.scrollHeight > el.clientHeight + 1);
  expect(scrollable).toBe(true);
  for (const target of [firstCheckbox, firstRule, fillButton]) {
    await target.scrollIntoViewIfNeeded();
    await insideViewport(target);
  }
  await fillButton.click();

  await expect(modal.getByLabel('새 방식 평가 기준')).toHaveValue(`${existingCriteria}\n- ${editedRule}`);
  const styleRules = modal.getByRole('list', { name: '평가 방식 표현 규칙' });
  await expect(styleRules).toContainText(styleRule);
  await page.screenshot({ path: info.outputPath('longtext-rule-extraction-920x680.png') });

  await modal.getByLabel('새 방식 이름').fill('합성 긴 글 방식');
  const save = modal.getByRole('button', { name: '저장', exact: true });
  await save.scrollIntoViewIfNeeded();
  await insideViewport(save);
  await save.click();

  await expect.poll(async () => page.evaluate(() => {
    const raw = localStorage.getItem('adr_note_settings_v1');
    const settings = raw ? JSON.parse(raw) : null;
    const profile = settings?.reportConfig?.evaluationProfiles?.[0];
    return profile ? { criteria: profile.criteria, styleRules: profile.styleRules } : null;
  })).toMatchObject({
    criteria: `${existingCriteria}\n- ${editedRule}`,
    styleRules: [styleRule],
  });
  expect(await page.evaluate(() => (window as any).__browserTestCalls)).toEqual(['rule-extract']);
  expect(unexpected).toEqual([]);
});

test('linked writing note stays usable in a narrow workspace and survives step changes', async ({ page }, info) => {
  await page.setViewportSize({ width: 1024, height: 768 });
  const unexpected = await prepare(page);
  await page.getByTestId('home-new-doc').click();
  const editor = page.locator('[data-asec="detail"] .a4-editor[contenteditable="true"]');
  const source = '앞 문장. 연결할 합성 구절. 뒤 문장.';
  await editor.fill(source);
  await editor.evaluate((el) => {
    const text = el.firstChild!;
    const start = text.textContent!.indexOf('연결할 합성 구절');
    const range = document.createRange();
    range.setStart(text, start);
    range.setEnd(text, start + '연결할 합성 구절'.length);
    const selection = window.getSelection()!;
    selection.removeAllRanges();
    selection.addRange(range);
    el.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
  });
  await page.getByRole('button', { name: '메모에 추가' }).click();
  const notes = page.getByRole('complementary', { name: '본문 메모' });
  const note = notes.getByRole('textbox', { name: '메모 1' });
  await note.fill('좁은 화면에서도 보이는 긴 합성 메모입니다. 연결된 구절과 내용을 확인합니다.');
  const mention = notes.getByRole('button', { name: '@연결할 합성 구절' });
  await expect(mention).toBeVisible();
  await mention.scrollIntoViewIfNeeded();
  await insideViewport(mention);
  await insideViewport(note);
  await mention.click();
  await expect(mention).toHaveAttribute('aria-current', 'location');
  await expect(editor).toHaveText(source);
  await page.screenshot({ path: info.outputPath('linked-note-narrow.png') });
  await page.getByRole('button', { name: '② 첨삭', exact: true }).click();
  await expect(notes).toHaveCount(0);
  await page.getByRole('button', { name: '① 쓰기', exact: true }).click();
  await expect(page.getByRole('textbox', { name: '메모 1' })).toHaveValue('좁은 화면에서도 보이는 긴 합성 메모입니다. 연결된 구절과 내용을 확인합니다.');
  expect(unexpected).toEqual([]);
});

test('0.1.28 A4 editing regression matrix keeps newlines, selection, note anchors, long text, zoom, and save/reopen', async ({ page }, info) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  const unexpected = await prepare(page);
  await page.getByTestId('home-new-doc').click();
  const editor = page.locator('[data-asec="detail"] .a4-editor[contenteditable="true"]');
  const source = '첫째 줄 합성 기록\n둘째 줄: 합성약 A 복용 후 발진\n셋째 줄: 추적 관찰 중';
  await editor.fill(source);
  await editor.press('End');
  await expect(editor).toContainText('첫째 줄 합성 기록');
  await expect(editor).toContainText('둘째 줄: 합성약 A 복용 후 발진');
  await expect(editor).toContainText('셋째 줄: 추적 관찰 중');
  expect(await editor.innerText()).toBe(source);

  await editor.click();
  await editor.evaluate((el) => {
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    const nodes = Array.from({ length: 20 }, () => walker.nextNode()).filter((node): node is Text => Boolean(node));
    const fullText = nodes.map((node) => node.data).join('');
    const startOffset = fullText.indexOf('둘째 줄');
    const endOffset = fullText.indexOf('셋째 줄');
    let offset = 0;
    const range = document.createRange();
    let hasStart = false;
    for (const node of nodes) {
      const next = offset + node.data.length;
      if (!hasStart && startOffset <= next) {
        range.setStart(node, Math.max(0, startOffset - offset));
        hasStart = true;
      }
      if (hasStart && endOffset <= next) {
        range.setEnd(node, Math.max(0, endOffset - offset));
        break;
      }
      offset = next;
    }
    const selection = window.getSelection()!;
    selection.removeAllRanges();
    selection.addRange(range);
    el.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
  });
  await expect(page.getByRole('button', { name: '채팅에 추가' })).toBeVisible();
  const contextSummary = page.getByLabel('AI에 전달할 현재 맥락');
  await expect(contextSummary).toContainText('선택 영역');
  await expect(page.getByRole('button', { name: '메모에 추가' })).toBeVisible();
  await page.getByRole('button', { name: '메모에 추가' }).click();
  await page.getByRole('textbox', { name: '메모 1' }).fill('줄바꿈 선택 연결 메모');

  const mention = page.getByRole('button', { name: /@둘째 줄/ });
  await mention.click();
  await expect(mention).toHaveAttribute('aria-current', 'location');

  const longLines = Array.from({ length: 48 }, (_, index) => `${index + 1}. 초장문합성약품명과날짜2026-12-14-${'X'.repeat(18)}`).join('\n');
  await editor.fill(`${source}\n${longLines}`);
  await page.getByRole('button', { name: '문서 축소' }).click();
  await page.getByRole('button', { name: '문서 축소' }).click();
  await page.getByRole('button', { name: '문서 축소' }).click();
  await expect(page.getByRole('button', { name: '현재 배율 70%' })).toBeVisible();
  await page.getByRole('button', { name: '문서 확대' }).click();
  await expect(page.getByRole('button', { name: '현재 배율 80%' })).toBeVisible();
  expect(await editor.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true);

  await page.waitForFunction(() => Object.keys(localStorage).some((key) => key.startsWith('adr_browser_case_')));
  await page.reload();
  await expect(page.getByTestId('home-library')).toBeVisible();
  await dismissIntro(page);
  const card = page.locator('.doc-card:not(.doc-card-new)').filter({ hasText: '첫째 줄 합성 기록' }).first();
  await expect(card).toBeVisible();
  await card.locator('.doc-card-open').click();
  const reopened = page.locator('[data-asec="detail"] .a4-editor[contenteditable="true"]');
  await expect(reopened).toContainText('첫째 줄 합성 기록');
  await expect(reopened).toContainText('초장문합성약품명과날짜2026-12-14');
  await page.screenshot({ path: info.outputPath('phase4-a4-editing-regression.png') });
  expect(unexpected).toEqual([]);
});

test('A4 zoom keeps inline proposal geometry and writing-note connector coordinates aligned', async ({ page }, info) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  const unexpected = await prepare(page);
  await page.getByTestId('home-new-doc').click();
  const editor = page.locator('[data-asec="detail"] .a4-editor[contenteditable="true"]');
  const source = '합성 기록: 추적보고 및 확인후 평가안됨.';
  await editor.fill(source);
  await page.getByRole('button', { name: '첨삭으로 →', exact: true }).click();
  const inline = page.getByTestId('ruby-inline-editor');
  await expect(inline.getByRole('button', { name: '추적 보고 적용' })).toBeVisible();
  for (let index = 0; index < 3; index += 1) await page.getByRole('button', { name: '문서 축소' }).click();
  await expect(page.getByRole('button', { name: '현재 배율 70%' })).toBeVisible();
  const proposal = inline.getByRole('button', { name: '추적 보고 적용' });
  const base = inline.getByText('추적보고', { exact: true });
  const proposalBox = await proposal.boundingBox();
  const baseBox = await base.boundingBox();
  expect(proposalBox).not.toBeNull();
  expect(baseBox).not.toBeNull();
  expect(Math.abs((proposalBox!.x + proposalBox!.width / 2) - (baseBox!.x + baseBox!.width / 2))).toBeLessThan(90);
  expect(proposalBox!.x).toBeGreaterThanOrEqual(0);
  expect(proposalBox!.x + proposalBox!.width).toBeLessThanOrEqual(1280);
  await page.getByRole('button', { name: '① 쓰기', exact: true }).click();
  const writeEditor = page.locator('[data-asec="detail"] .a4-editor[contenteditable="true"]');
  await writeEditor.fill(`${source}\n${source}\n합성 메모 대상 문장`);
  await writeEditor.evaluate((el) => {
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    const nodes = Array.from({ length: 20 }, () => walker.nextNode()).filter((node): node is Text => Boolean(node));
    const fullText = nodes.map((node) => node.data).join('');
    const startOffset = fullText.indexOf('합성 메모 대상 문장');
    let offset = 0;
    const range = document.createRange();
    for (const node of nodes) {
      const next = offset + node.data.length;
      if (startOffset >= offset && startOffset < next) range.setStart(node, startOffset - offset);
      const endOffset = startOffset + '합성 메모 대상 문장'.length;
      if (endOffset > offset && endOffset <= next) {
        range.setEnd(node, endOffset - offset);
        break;
      }
      offset = next;
    }
    const selection = window.getSelection()!;
    selection.removeAllRanges();
    selection.addRange(range);
    el.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
  });
  await expect(page.getByLabel('AI에 전달할 현재 맥락')).toContainText('선택 영역');
  await page.getByRole('button', { name: '메모에 추가' }).click();
  const notes = page.getByRole('complementary', { name: '본문 메모' });
  await expect(notes).toBeVisible();
  await notes.getByRole('textbox', { name: '메모 1' }).fill('배율 70% 연결 메모');
  await expect.poll(() => page.locator('svg.a4-note-connectors').count()).toBeGreaterThan(0);
  const geometry = await page.evaluate(() => {
    const svg = document.querySelector<SVGSVGElement>('svg.a4-note-connectors');
    const polyline = svg?.querySelector('polyline');
    const pane = document.getElementById('docPane')?.getBoundingClientRect();
    const card = document.querySelector('aside[aria-label="본문 메모"] section')?.getBoundingClientRect();
    const mention = document.querySelector('.a4-sticky-mention')?.getBoundingClientRect();
    const editor = document.querySelector<HTMLElement>('[data-asec="detail"] .a4-editor');
    let anchor: { left: number; right: number; top: number; bottom: number; height: number } | null = null;
    const anchorText = '합성 메모 대상 문장';
    if (editor) {
      const walker = document.createTreeWalker(editor, NodeFilter.SHOW_TEXT);
      const nodes: Text[] = [];
      let node: Node | null = walker.nextNode();
      while (node) {
        nodes.push(node as Text);
        node = walker.nextNode();
      }
      const fullText = nodes.map((item) => item.data).join('');
      const start = fullText.indexOf(anchorText);
      if (start >= 0) {
        let offset = 0;
        let startNode: Text | undefined;
        let endNode: Text | undefined;
        let startOffset = 0;
        let endOffset = 0;
        for (const item of nodes) {
          const next = offset + item.data.length;
          if (!startNode && start >= offset && start < next) {
            startNode = item;
            startOffset = start - offset;
          }
          const end = start + anchorText.length;
          if (end > offset && end <= next) {
            endNode = item;
            endOffset = end - offset;
            break;
          }
          offset = next;
        }
        if (startNode && endNode) {
          const range = document.createRange();
          range.setStart(startNode, startOffset);
          range.setEnd(endNode, endOffset);
          const rects = Array.from(range.getClientRects());
          const rect = rects[rects.length - 1];
          if (rect) {
            anchor = {
              left: rect.left, right: rect.right, top: rect.top,
              bottom: rect.bottom, height: rect.height,
            };
          }
        }
      }
    }
    const points = (polyline?.getAttribute('points') || '')
      .trim()
      .split(/\s+/)
      .filter(Boolean)
      .map((pair) => pair.split(',').map(Number));
    return { pane, card, mention, anchor, points };
  });
  expect(geometry.pane).not.toBeUndefined();
  expect(geometry.card).not.toBeUndefined();
  expect(geometry.mention).not.toBeUndefined();
  expect(geometry.anchor).not.toBeNull();
  expect(geometry.points).toHaveLength(3);
  const [first, , last] = geometry.points;
  const firstX = geometry.pane!.left + first[0];
  const firstY = geometry.pane!.top + first[1];
  const lastX = geometry.pane!.left + last[0];
  const lastY = geometry.pane!.top + last[1];
  // Start at the highlighted sentence's right edge and end at the note card edge,
  // vertically centered on the mention. This catches zoom-related drift.
  expect(Math.abs(firstX - Math.min(geometry.anchor!.right, geometry.pane!.right - 4))).toBeLessThan(4);
  expect(Math.abs(firstY - (geometry.anchor!.top + geometry.anchor!.height / 2))).toBeLessThan(4);
  const edgeDistance = Math.min(
    Math.abs(lastX - geometry.card!.left),
    Math.abs(lastX - geometry.card!.right),
  );
  expect(edgeDistance).toBeLessThan(4);
  expect(Math.abs(lastY - (geometry.mention!.top + geometry.mention!.height / 2))).toBeLessThan(4);
  await page.screenshot({ path: info.outputPath('phase4-a4-zoom-geometry.png') });
  expect(unexpected).toEqual([]);
});

test('review confirmation keeps judgment requests open and runs one read-only evaluation', async ({ page }, info) => {
  const unexpected = await prepare(page);
  const synthetic = createBlankCase();
  Object.assign(synthetic, {
    id: 'synth_review_judgment',
    dateSort: '2026-12-11',
    shortLabel: '합성 리뷰 판단',
    title: '합성 리뷰 판단 요청',
    detail: '합성약 A 투여 후 발진. 발현일 확인 필요.',
    rawEmr: '합성약 A 투여 후 발진. 발현일 확인 필요.',
    lastStep: 3,
    isBlank: false,
    suspectRows: [{
      drug: '합성약 A', kpicQuery: '합성약 A', dose: '', doseNote: '', freq: '', interval: '',
      startDate: '2026-12-01', endDate: '', indication: '', meddraCode: '', action: '', rechallenge: '', lot: '',
    }],
    adrRows: [{
      term: '발진', meddra: '', startDate: '', endDate: '', timeNote: '', outcome: '회복중', sae: '', action: '',
    }],
    editQuestionItems: [
      { id: 'q_date', question: '발진의 발현일은 언제인가요?', options: [], slot: 'onset', targetAdr: '발진', targetRowKind: 'adr', status: 'open' },
      { id: 'q_guide', question: '사용한 평가 지침은 무엇인가요?', options: [], slot: 'record_gap', status: 'open' },
    ],
  });
  await seedSyntheticCase(page, synthetic);

  const calls = () => page.evaluate(() => (window as any).__browserTestCalls?.length ?? 0);
  const savedStatus = (needle: string) => page.evaluate((text) => {
    const raw = localStorage.getItem('adr_browser_case_synth_review_judgment');
    const saved = raw ? JSON.parse(raw) : null;
    return saved?.editQuestionItems?.find((q: { question: string }) => q.question.includes(text))?.status ?? null;
  }, needle);

  const reviewButton = page.getByRole('button', { name: '다시 리뷰', exact: true });
  await expect(reviewButton).toBeEnabled();
  await reviewButton.click();
  let dialog = page.getByRole('dialog', { name: '리뷰 전 확인' });
  await expect(dialog).toBeVisible();

  // 날짜 질문에 판단을 부탁해도 날짜 조회로 흡수하지 않고 읽기 전용 AI 평가를 한 번 실행한다.
  await dialog.getByLabel('발진의 발현일은 언제인가요? 직접 입력').fill('판단 좀 해줘');
  await dialog.getByLabel('발진의 발현일은 언제인가요? 직접 입력').press('Enter');
  await expect.poll(calls).toBe(1);
  await expect(dialog).toBeHidden();
  await expect.poll(() => savedStatus('발현일')).toBe('open');

  // 답변 방법을 묻는 표현도 답변으로 저장하지 않고 읽기 전용 평가로 보낸다.
  await reviewButton.click();
  dialog = page.getByRole('dialog', { name: '리뷰 전 확인' });
  await expect(dialog).toBeVisible();
  await dialog.getByLabel('발진의 발현일은 언제인가요? 직접 입력').fill('이 질문 어떻게 답해야 해?');
  await dialog.getByLabel('발진의 발현일은 언제인가요? 직접 입력').press('Enter');
  await expect.poll(calls).toBe(2);
  await expect(dialog).toBeHidden();
  await expect.poll(() => savedStatus('발현일')).toBe('open');

  // 다시 열어 날짜를 정상 답변으로 저장하면 다음 질문이 나타난다.
  await reviewButton.click();
  dialog = page.getByRole('dialog', { name: '리뷰 전 확인' });
  await expect(dialog).toBeVisible();
  await dialog.getByLabel('발진의 발현일은 언제인가요? 직접 입력').fill('2026-12-01');
  await dialog.getByLabel('발진의 발현일은 언제인가요? 직접 입력').press('Enter');
  await expect(dialog.getByText('사용한 평가 지침은 무엇인가요?')).toBeVisible();
  await expect.poll(() => savedStatus('발현일')).toBe('answered');

  // 평가 지침 질문의 판단 요청도 답변으로 저장하지 않는다.
  await dialog.getByLabel('사용한 평가 지침은 무엇인가요? 직접 입력').fill('이 질문은 네가 판단해줘');
  await dialog.getByLabel('사용한 평가 지침은 무엇인가요? 직접 입력').press('Enter');
  await expect.poll(calls).toBe(3);
  await expect(dialog).toBeHidden();
  await expect.poll(() => savedStatus('평가 지침')).toBe('open');

  // 지침을 근거로 판단해 달라는 요청도 읽기 전용 평가로 보낸다.
  await reviewButton.click();
  dialog = page.getByRole('dialog', { name: '리뷰 전 확인' });
  await expect(dialog).toBeVisible();
  await dialog.getByLabel('사용한 평가 지침은 무엇인가요? 직접 입력').fill('지침을 보고 판단해줘');
  await dialog.getByLabel('사용한 평가 지침은 무엇인가요? 직접 입력').press('Enter');
  await expect.poll(calls).toBe(4);
  await expect(dialog).toBeHidden();
  await expect.poll(() => savedStatus('평가 지침')).toBe('open');

  // 담당자의 진술은 AI 요청이 아니라 사용자 답변으로 저장한다.
  await reviewButton.click();
  dialog = page.getByRole('dialog', { name: '리뷰 전 확인' });
  await expect(dialog).toBeVisible();
  await dialog.getByLabel('사용한 평가 지침은 무엇인가요? 직접 입력').fill('담당의가 평가함');
  await dialog.getByLabel('사용한 평가 지침은 무엇인가요? 직접 입력').press('Enter');
  await expect.poll(() => savedStatus('평가 지침')).toBe('answered');
  await expect.poll(calls).toBe(4);

  const customRuleCount = await page.evaluate(() => {
    const raw = localStorage.getItem('adr_note_settings_v1');
    const saved = raw ? JSON.parse(raw) : null;
    return saved?.reportConfig?.customRules?.length ?? 0;
  });
  expect(customRuleCount).toBe(0);
  expect(unexpected).toEqual([]);
  await page.screenshot({ path: info.outputPath('review-judgment-request.png') });
});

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
  await expect.poll(rules).toHaveLength(1);
  expect(await rules()).toEqual([
    expect.objectContaining({ text: '앞으로 모든 보고서는 존댓말로 작성해줘.', enabled: true }),
  ]);
  expect(unexpected).toEqual([]);
  await page.screenshot({ path: info.outputPath('one-time-style-rules-chat.png') });
});

test('H17 glass UI, swapped home preview, anchored picker, toggle, dock capsule, and 920x680 bounds', async ({ page }, info) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const unexpected = await prepare(page);

  const syntheticHomeCaseA = {
    ...createBlankCase(),
    id: 'h17_case_a',
    isBlank: false,
    title: '합성 약물 A 발진 추적 보고',
    dept: '알레르기내과',
    suspectedDrug: '합성약 A 500mg PO',
    lastStep: 2 as const,
    dateSort: '2026-12-13',
    dateBadge: '12/13',
    detail: '가상약 A 500mg 투여 3일 후 전신 홍반성 발진이 발생하여 투여를 중단하였고, 보존적 처치 후 5일 이내 호전되었습니다. 재투여는 시행하지 않았으며 병용약 변화는 없었습니다.',
    suspectRows: [{
      drug: '합성약 A 500mg PO',
      kpicQuery: '합성약A',
      dose: '500',
      doseNote: '500mg',
      freq: '1',
      interval: '1',
      startDate: '2026-12-01',
      endDate: '2026-12-03',
      indication: '합성 적응증',
      meddraCode: '',
      action: '투여중지',
      rechallenge: '재투여 안함',
      lot: '',
    }],
    adrRows: [{
      term: '전신 발진',
      meddra: '',
      startDate: '2026-12-03',
      endDate: '2026-12-08',
      timeNote: '',
      outcome: '회복됨',
      sae: '비중대',
      action: '대증 처치',
    }],
  };
  const syntheticHomeCaseB = {
    ...createBlankCase(),
    id: 'h17_case_b',
    isBlank: false,
    title: '합성 약물 B 간수치 상승 보고',
    dept: '소화기내과',
    suspectedDrug: '합성약 B 20mg PO',
    lastStep: 3 as const,
    dateSort: '2026-12-12',
    dateBadge: '12/12',
    detail: '가상약 B 복용 2주 후 간효소 수치 상승이 관찰되어 추적 검사 중입니다.',
    suspectRows: [{
      drug: '합성약 B 20mg PO',
      kpicQuery: '합성약B',
      dose: '20',
      doseNote: '20mg',
      freq: '1',
      interval: '1',
      startDate: '2026-11-20',
      endDate: '2026-12-04',
      indication: '합성 적응증',
      meddraCode: '',
      action: '투여중지',
      rechallenge: '재투여 안함',
      lot: '',
    }],
    adrRows: [{
      term: '간효소 수치 상승',
      meddra: '',
      startDate: '2026-12-04',
      endDate: '',
      timeNote: '',
      outcome: '회복중',
      sae: '비중대',
      action: '추적 관찰',
    }],
  };
  await page.evaluate(([a, b]) => {
    localStorage.setItem(`adr_browser_case_${a.id}`, JSON.stringify(a));
    localStorage.setItem(`adr_browser_case_${b.id}`, JSON.stringify(b));
  }, [syntheticHomeCaseA, syntheticHomeCaseB]);
  await page.reload({ waitUntil: 'domcontentloaded' });

  await expect(page.locator('#arrival')).toBeVisible();
  await dismissIntro(page);
  await expect(page.getByTestId('home-library')).toBeVisible();
  await expect(page.locator('.folio')).toBeVisible();
  await expect.poll(() =>
    page.evaluate(() => document.querySelector('[data-theme]')?.getAttribute('data-theme')),
  ).toBe('clean');
  await expect(page.locator('.theme-sw')).toHaveCount(0);

  await expect(page.locator('#paper-title')).toHaveText('합성 약물 A 발진 추적 보고');
  await expect(page.locator('.sheet-detail')).toContainText('전신 홍반성 발진');
  await expect(page.getByRole('button', { name: '이 문서 열기 →' })).toHaveCount(0);
  const folderBtn = page.locator('.folio .folder');
  await expect(folderBtn).toBeVisible();
  await page.getByTestId('doc-card-h17_case_b').hover();
  await expect(page.locator('#paper-title')).toHaveText('합성 약물 B 간수치 상승 보고');
  await expect(folderBtn).toHaveAttribute('data-pop', 'a');
  await page.getByTestId('doc-card-h17_case_a').hover();
  await expect(page.locator('#paper-title')).toHaveText('합성 약물 A 발진 추적 보고');
  await expect(folderBtn).toHaveAttribute('data-pop', 'b');
  await page.screenshot({ path: info.outputPath('h17-home-1440.png') });

  await page.setViewportSize({ width: 1280, height: 800 });
  const folioBox = await page.locator('.folio').boundingBox();
  const gridBox = await page.locator('.home-grid').boundingBox();
  expect(folioBox).not.toBeNull();
  expect(gridBox).not.toBeNull();
  expect(folioBox!.x + folioBox!.width).toBeLessThanOrEqual(gridBox!.x + 16);
  await page.screenshot({ path: info.outputPath('h17-home-1280.png') });

  await page.setViewportSize({ width: 920, height: 680 });
  await expect(folderBtn).toBeVisible();
  await page.screenshot({ path: info.outputPath('h17-home-920.png') });

  await folderBtn.click();
  await expect(page.locator('.theme-sw')).toHaveCount(0);

  const pickerBtn = page.locator('.case-picker-btn');
  await expect(pickerBtn).toBeVisible();
  const btnBox = await pickerBtn.boundingBox();
  await pickerBtn.click();
  const popCases = page.locator('#popCases');
  await insideViewport(popCases);
  const popBox = await popCases.boundingBox();
  expect(btnBox).not.toBeNull();
  expect(popBox).not.toBeNull();
  expect(popBox!.y).toBeGreaterThanOrEqual(btnBox!.y + btnBox!.height - 6);
  expect(Math.abs(popBox!.x - btnBox!.x)).toBeLessThanOrEqual(140);
  await page.screenshot({ path: info.outputPath('h17-picker-920.png') });
  await page.keyboard.press('Escape');
  await expect(popCases).toBeHidden();

  const askBtn = page.getByRole('button', { name: '질문', exact: true });
  const execBtn = page.getByRole('button', { name: '실행', exact: true });
  await expect(askBtn).toBeVisible();
  await expect(execBtn).toBeVisible();
  await askBtn.click();
  await expect(page.getByText('문서 수정 없이 답변만')).toBeVisible();
  await insideViewport(page.locator('.composer-bar'));
  await insideViewport(page.getByRole('button', { name: '보내기' }));
  await insideViewport(page.locator('.llm-trigger'));
  await page.screenshot({ path: info.outputPath('h17-proofreading-ask-920.png') });

  await execBtn.click();
  await expect(page.getByRole('button', { name: '쓰기만', exact: true })).toBeVisible();
  await page.evaluate(() => {
    (window as unknown as { __browserTestWriting?: boolean }).__browserTestWriting = true;
  });
  await page.locator('#chatInput').fill('합성 경과를 작성해줘.');
  await page.getByRole('button', { name: '보내기' }).click();
  const aiBubble = page.locator('.msg.ai .msg-bubble').first();
  await expect(aiBubble).toBeVisible();
  const aiBg = await aiBubble.evaluate((el) => getComputedStyle(el).backgroundColor);
  expect(aiBg).toBe('rgb(242, 244, 248)');

  const dockFlow = page.locator('.chat-mascot-dock .live-review-flow');
  await expect(dockFlow).toBeVisible();
  await expect(dockFlow).not.toContainText('최근 흐름');
  await expect(dockFlow).not.toContainText('실시간 흐름');
  await insideViewport(page.locator('.composer-bar'));
  await insideViewport(page.locator('.llm-trigger'));
  await insideViewport(page.getByRole('button', { name: '보내기' }));
  const checkComposerNonOverlap = async () => {
    const sendBox = await page.getByRole('button', { name: '보내기' }).boundingBox();
    expect(sendBox).not.toBeNull();
    const icons = page.locator('.composer-bar .cmp-icon-btn');
    const iconCount = await icons.count();
    expect(iconCount).toBe(3);
    for (let i = 0; i < iconCount; i++) {
      const iconBox = await icons.nth(i).boundingBox();
      expect(iconBox).not.toBeNull();
      const horizontalClear = sendBox!.x >= iconBox!.x + iconBox!.width - 1 || iconBox!.x >= sendBox!.x + sendBox!.width - 1;
      const verticalClear = sendBox!.y >= iconBox!.y + iconBox!.height - 1 || iconBox!.y >= sendBox!.y + sendBox!.height - 1;
      expect(horizontalClear || verticalClear).toBe(true);
    }
  };
  await checkComposerNonOverlap();
  await expect.poll(() =>
    page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1),
  ).toBe(true);
  await page.screenshot({ path: info.outputPath('h17-proofreading-exec-920.png') });

  await page.setViewportSize({ width: 820, height: 640 });
  await expect(page.locator('#workspaceGrid')).toHaveClass(/chat-hidden/);
  await page.getByRole('button', { name: 'AI 도우미' }).click();
  await expect(page.locator('#workspaceGrid')).not.toHaveClass(/chat-hidden/);
  await insideViewport(page.locator('.composer-bar'));
  await insideViewport(page.locator('.llm-trigger'));
  await insideViewport(page.getByRole('button', { name: '보내기' }));
  await checkComposerNonOverlap();
  await expect.poll(() =>
    page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1),
  ).toBe(true);
  await page.screenshot({ path: info.outputPath('h17-proofreading-820.png') });

  await page.setViewportSize({ width: 920, height: 680 });
  if (await page.locator('#workspaceGrid').evaluate((el) => el.classList.contains('chat-hidden'))) {
    await page.getByRole('button', { name: 'AI 도우미' }).click();
  }
  await page.getByRole('button', { name: '③ 리뷰', exact: true }).click();
  await expect(page.getByRole('button', { name: '다시 리뷰', exact: true })).toBeVisible();
  await page.screenshot({ path: info.outputPath('h17-review-920.png') });

  await page.getByRole('button', { name: '설정', exact: true }).first().click();
  const wizard = page.getByTestId('onboarding-wizard');
  await expect(wizard).toBeVisible();
  await expect(wizard.getByRole('button', { name: /건너뛰기/ })).toHaveCount(0);
  const card1Heading = wizard.getByRole('heading', { name: '어떤 방식으로 AI를 연결할까요?' });
  await expect(card1Heading).toBeVisible();
  const card1Box = await wizard.boundingBox();
  const h1Box = await card1Heading.boundingBox();
  expect(card1Box).not.toBeNull();
  expect(h1Box).not.toBeNull();
  expect(card1Box!.y).toBeGreaterThanOrEqual(0);
  expect(h1Box!.y).toBeGreaterThanOrEqual(0);
  await insideViewport(wizard);
  await page.screenshot({ path: info.outputPath('h17-settings-step1-920.png') });

  await wizard.getByRole('button', { name: /^다음/ }).click();
  const card2Heading = wizard.getByRole('heading').first();
  await expect(card2Heading).toBeVisible();
  const card2Box = await wizard.boundingBox();
  const h2Box = await card2Heading.boundingBox();
  expect(card2Box).not.toBeNull();
  expect(h2Box).not.toBeNull();
  expect(card2Box!.y).toBeGreaterThanOrEqual(0);
  expect(h2Box!.y).toBeGreaterThanOrEqual(0);
  await insideViewport(wizard);
  await page.screenshot({ path: info.outputPath('h17-settings-step2-920.png') });

  await wizard.getByRole('button', { name: '자세한 설정' }).click();
  const detailedModal = page.getByTestId('detailed-settings-modal');
  await expect(detailedModal).toBeVisible();
  await detailedModal.getByRole('button', { name: 'AI · 모델' }).click();
  await page.screenshot({ path: info.outputPath('h17-detail-ai-920.png') });
  await detailedModal.getByRole('button', { name: '화면 · UI/UX' }).click();
  await expect(detailedModal.getByText('화면 배경 톤')).toHaveCount(0);
  await page.screenshot({ path: info.outputPath('h17-detail-uiux-920.png') });
  await detailedModal.getByRole('button', { name: '설정 닫기' }).click();
  await expect(detailedModal).toBeHidden();
  expect(unexpected).toEqual([]);
});
