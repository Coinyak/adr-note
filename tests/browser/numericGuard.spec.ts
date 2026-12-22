import { expect, test } from '@playwright/test';
import { createBlankCase } from '../../src/data/seedCases';
import { dismissIntro, prepare, seedSyntheticCase } from './support/workspaceHarness';

test('AI numeric mismatch is held in its field, kept in verification, and preserved after reopen', async ({ page }, info) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const unexpected = await prepare(page);
  const synthetic = {
    ...createBlankCase(),
    id: 'synthetic_numeric_hold',
    isBlank: false,
    title: '합성 수치 보류 사례',
    rawEmr: '2026-12-01 합성약 A 10mg 투여 후 발진. ANC 420/µL 확인. 중단 후 호전.',
    detail: '합성약 A 투여 후 발진. ANC 420/µL 확인.',
    lastStep: 3,
  };
  await seedSyntheticCase(page, synthetic);
  await page.evaluate(() => {
    (window as any).__browserTestReviewUpdate = {
      adrRows: [
        { term: '발진', startDate: '2026-12-01', endDate: '', timeNote: 'ANC 240/µL', outcome: '회복됨', sae: '비중대', action: '' },
        { term: '두통', startDate: '', endDate: '', timeNote: '', outcome: '회복중', sae: '비중대', action: '' },
      ],
      opinion: '합성 검토의견입니다.',
    };
  });
  await page.getByRole('button', { name: '② 리뷰', exact: true }).click();
  await page.getByRole('button', { name: '다시 리뷰', exact: true }).click();
  await expect.poll(async () => page.evaluate(() => ((window as any).__browserTestCalls || []).includes('review'))).toBe(true);
  await expect(page.getByText('두통', { exact: true }).first()).toBeVisible();
  await expect(page.locator('body')).not.toContainText('ANC 240');
  const summaryCard = page.getByRole('region', { name: '검증 요약' });
  await expect(summaryCard).toContainText('수치·표기 확인 필요');
  await summaryCard.getByText('상세 내용 보기').click();
  await expect(summaryCard).toContainText('timeNote');
  await expect(summaryCard).toContainText('ANC');
  await expect.poll(async () => page.evaluate(() => {
    const raw = localStorage.getItem('adr_browser_case_synthetic_numeric_hold');
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    const rows = parsed.adrRows || [];
    return {
      firstTimeNote: rows.find((row: { term: string }) => row.term === '발진')?.timeNote,
      hasHeadache: rows.some((row: { term: string }) => row.term === '두통'),
      hasBadValue: JSON.stringify(rows).includes('240'),
    };
  })).toEqual({ firstTimeNote: '', hasHeadache: true, hasBadValue: false });
  await page.screenshot({ path: info.outputPath('numeric-hold-review-1440.png') });

  await page.reload();
  await dismissIntro(page);
  await page.locator('.doc-card-open').first().click();
  await page.getByRole('button', { name: '② 리뷰', exact: true }).click();
  await expect(page.getByText('두통', { exact: true }).first()).toBeVisible();
  await expect(page.locator('body')).not.toContainText('ANC 240');
  await expect(page.locator('body')).toContainText('ANC 420');
  await page.screenshot({ path: info.outputPath('numeric-hold-reopen-1440.png') });
  expect(unexpected).toEqual([]);
});

test('held numeric proposals stay confirm-only, reject/confirm explicitly, and blocked detail shows its reason instead of success', async ({ page }, info) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const unexpected = await prepare(page);
  const synthetic = {
    ...createBlankCase(),
    id: 'synthetic_numeric_confirm',
    isBlank: false,
    title: '합성 수치 확인 제안 사례',
    rawEmr: '2026-12-01 합성약 A 10mg 투여 후 발진. ANC 420/µL 확인. 중단 후 호전.',
    detail: '합성약 A 투여 후 발진. ANC 420/µL 확인.',
    lastStep: 3,
  };
  await seedSyntheticCase(page, synthetic);
  await page.evaluate(() => {
    (window as any).__browserTestReviewUpdate = {
      adrRows: [
        { term: '발진', startDate: '2026-12-01', endDate: '', timeNote: 'ANC 240/µL', outcome: '회복됨', sae: '비중대', action: '' },
      ],
      detail: '합성약 A 투여 후 발진. ANC 240/µL 확인.',
      opinion: '발진은 ANC 240/µL로 확인되었습니다.',
    };
  });
  await page.getByRole('button', { name: '② 리뷰', exact: true }).click();
  await page.getByRole('button', { name: '다시 리뷰', exact: true }).click();
  await expect.poll(async () => page.evaluate(() => ((window as any).__browserTestCalls || []).includes('review'))).toBe(true);
  await expect(page.locator('body')).not.toContainText('ANC 240');
  await page.getByRole('tab', { name: /교정/ }).click();

  const tableCard = page.locator('.fix-card').filter({ hasText: '수치·함량 보류 확인 (이상반응 표)' });
  const detailCard = page.locator('.detail-proposal-card').filter({ hasText: '수치·날짜 보류 확인 (상세내용 제안)' });
  const opinionCard = page.locator('.fix-card').filter({ hasText: '수치·날짜 보류 확인 (검토의견 제안)' });
  await expect(tableCard).toBeVisible();
  await expect(detailCard).toBeVisible();
  await expect(opinionCard).toBeVisible();
  await expect(opinionCard).not.toContainText('현재 표는 유지');
  await expect(opinionCard.getByRole('button', { name: '의견 적용' })).toBeDisabled();
  await expect(page.getByRole('button', { name: /표·문장 모두 적용 \(0\)/ })).toBeDisabled();

  // 가드가 거절한 상세내용 후보는 적용 불가 사유와 다음 조작을 보이고, 수정 후 재검증해 적용한다.
  const detailApply = detailCard.getByRole('button', { name: '정리본 적용' });
  await expect(detailApply).toBeDisabled();
  await expect(detailCard).toContainText('보류');
  await expect(detailCard).toContainText('수정하거나 거부');
  const detailEditor = page.locator('[data-asec="detail"] .a4-editor');
  const adrSection = page.locator('.a4-sec').filter({ has: page.getByLabel('이상반응명 1') });
  await detailCard.getByLabel('상세내용 후보').fill('합성약 A 투여 후 발진. ANC 420/µL로 확인되었다.');
  await expect(detailApply).toBeEnabled();
  await detailApply.click();
  await expect(page.locator('.toast.show')).toContainText('반영했습니다');
  await expect(detailEditor).toContainText('ANC 420/µL');
  await expect(detailEditor).toContainText('확인되었다');
  await expect(detailEditor).not.toContainText('ANC 240');
  await expect(adrSection).not.toContainText('ANC 240');

  // 표 보류 확인은 개별 확인으로만 처리되고 현재 표를 유지한다.
  await tableCard.getByRole('button', { name: '확인', exact: true }).click();
  await expect(tableCard).toContainText('확인됨');
  await expect(detailEditor).not.toContainText('ANC 240');
  await expect(adrSection).not.toContainText('ANC 240');

  // 거절한 확인 제안은 사라지고 확인·거절 상태와 표 값이 저장된다.
  await opinionCard.getByRole('button', { name: '거부', exact: true }).click();
  await expect(opinionCard).toHaveCount(0);
  const savedState = () => page.evaluate(() => {
    const raw = localStorage.getItem('adr_browser_case_synthetic_numeric_confirm');
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    const pending = parsed.pendingProposals || [];
    const table = pending.find((item: { id?: string }) => item.id?.startsWith('sp_numeric_adr'));
    const opinion = pending.find((item: { id?: string }) => item.id?.startsWith('sp_numeric_opinion'));
    const row = (parsed.adrRows || []).find((item: { term?: string }) => item.term === '발진');
    return {
      tableApplied: table?.applied === true,
      opinionRejected: opinion?.rejected === true,
      timeNote: row?.timeNote ?? null,
      hasBadValue: JSON.stringify({ adrRows: parsed.adrRows, detail: parsed.detail, opinion: parsed.opinion }).includes('240'),
    };
  });
  await expect.poll(savedState).toMatchObject({
    tableApplied: true, opinionRejected: true, timeNote: '', hasBadValue: false,
  });
  await page.screenshot({ path: info.outputPath('numeric-hold-confirm-1440.png') });
  await page.reload();
  await dismissIntro(page);
  await page.locator('.doc-card-open').first().click();
  await page.getByRole('button', { name: '② 리뷰', exact: true }).click();
  await expect(page.locator('body')).not.toContainText('ANC 240');
  await expect(page.locator('body')).toContainText('ANC 420');
  await expect.poll(savedState).toMatchObject({
    tableApplied: true, opinionRejected: true, timeNote: '', hasBadValue: false,
  });
  expect(unexpected).toEqual([]);
});
