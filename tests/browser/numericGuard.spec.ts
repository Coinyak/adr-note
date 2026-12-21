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
