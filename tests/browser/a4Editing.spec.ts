import { expect, test } from '@playwright/test';
import { dismissIntro, prepare } from './support/workspaceHarness';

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
  await page.getByRole('button', { name: '② 리뷰', exact: true }).click();
  await page.getByRole('tab', { name: /교정/ }).click();
  await page.getByRole('button', { name: '교정 실행', exact: true }).click();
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
