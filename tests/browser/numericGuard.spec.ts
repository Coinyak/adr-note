import { expect, test } from '@playwright/test';
import { createBlankCase } from '../../src/data/seedCases';
import { dismissIntro, prepare, seedSyntheticCase } from './support/workspaceHarness';

test('AI numeric mismatch is preserved in view, flagged in verification/notice, and kept after reopen', async ({ page }, info) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const unexpected = await prepare(page);
  const synthetic = {
    ...createBlankCase(),
    id: 'synthetic_numeric_hold',
    isBlank: false,
    title: '합성 수치 보존 사례',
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
      detail: '합성약 A 투여 후 발진. ANC 240/µL 확인.',
      opinion: '발진은 ANC 240/µL로 확인되었습니다.',
    };
  });
  await page.getByRole('button', { name: '② 리뷰', exact: true }).click();
  await page.getByRole('button', { name: '다시 리뷰', exact: true }).click();
  await expect.poll(async () => page.evaluate(() => ((window as any).__browserTestCalls || []).includes('review'))).toBe(true);
  await expect(page.getByText('두통', { exact: true }).first()).toBeVisible();
  await expect(page.locator('body')).toContainText('ANC 240');
  await expect(page.locator('[data-asec="opinion"]')).toContainText('ANC 240');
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
    const pending = parsed.pendingProposals || [];
    return {
      firstTimeNote: rows.find((row: { term: string }) => row.term === '발진')?.timeNote,
      hasHeadache: rows.some((row: { term: string }) => row.term === '두통'),
      opinionHasBadValue: String(parsed.opinion || '').includes('ANC 240'),
      hasDuplicateNumericTextCard: pending.some((item: { id?: string }) =>
        item.id?.startsWith('sp_numeric_opinion') || item.id?.startsWith('sp_numeric_detail')),
    };
  })).toEqual({
    firstTimeNote: 'ANC 240/µL',
    hasHeadache: true,
    opinionHasBadValue: true,
    hasDuplicateNumericTextCard: false,
  });
  await page.screenshot({ path: info.outputPath('numeric-hold-review-1440.png') });

  await page.reload();
  await dismissIntro(page);
  await page.locator('.doc-card-open').first().click();
  await page.getByRole('button', { name: '② 리뷰', exact: true }).click();
  await expect(page.getByText('두통', { exact: true }).first()).toBeVisible();
  await expect(page.locator('body')).toContainText('ANC 240');
  await expect(page.locator('body')).toContainText('ANC 420');
  await page.screenshot({ path: info.outputPath('numeric-hold-reopen-1440.png') });
  expect(unexpected).toEqual([]);
});

test('legacy saved sp_numeric_* blocked cards still open, show 확인 필요 with warning, and apply or reject individually', async ({ page }, info) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const unexpected = await prepare(page);
  const synthetic = {
    ...createBlankCase(),
    id: 'synthetic_numeric_confirm',
    isBlank: false,
    title: '합성 예전 보류 카드 사례',
    rawEmr: '2026-12-01 합성약 A 10mg 투여 후 발진. ANC 420/µL 확인. 중단 후 호전.',
    detail: '합성약 A 투여 후 발진. ANC 420/µL 확인.',
    opinion: '기존 검토의견 ANC 420/µL.',
    lastStep: 3,
    pendingProposals: [
      {
        id: 'sp_numeric_detail_legacy',
        kind: 'detail',
        label: '수치·날짜 보류 확인 (상세내용 제안)',
        summary: '예전 저장 상세내용 보류 카드',
        payload: { revisedDetail: '합성약 A 투여 후 발진. ANC 240/µL 확인.' },
        applied: false,
        confirmOnly: true,
        blocked: true,
        warning: '수치·날짜 근거가 원문과 달라 상세내용을 확인해 주세요.',
      },
      {
        id: 'sp_numeric_opinion_legacy',
        kind: 'opinion',
        label: '수치·날짜 보류 확인 (검토의견 제안)',
        summary: '예전 저장 검토의견 보류 카드',
        payload: { opinion: '발진은 ANC 240/µL로 확인되었습니다.' },
        applied: false,
        confirmOnly: true,
        blocked: true,
        warning: '수치·날짜 근거가 원문과 달라 검토의견을 확인해 주세요.',
      },
    ],
  };
  await seedSyntheticCase(page, synthetic);
  await page.getByRole('button', { name: '② 리뷰', exact: true }).click();
  await page.getByRole('tab', { name: /교정/ }).click();

  const detailCard = page.locator('.detail-proposal-card').filter({ hasText: '수치·날짜 보류 확인 (상세내용 제안)' });
  const opinionCard = page.locator('.fix-card').filter({ hasText: '수치·날짜 보류 확인 (검토의견 제안)' });
  await expect(detailCard).toBeVisible();
  await expect(opinionCard).toBeVisible();
  await expect(detailCard).toContainText('확인 필요');
  await expect(detailCard).toContainText('수치·날짜 근거가 원문과 달라');
  await expect(opinionCard).toContainText('확인 필요');
  await expect(opinionCard).toContainText('수치·날짜 근거가 원문과 달라');

  const detailApply = detailCard.getByRole('button', { name: '정리본 적용' });
  const opinionApply = opinionCard.getByRole('button', { name: '의견 적용' });
  await expect(detailApply).toBeEnabled();
  await expect(opinionApply).toBeEnabled();

  await detailApply.click();
  await expect(page.locator('[data-asec="detail"] .a4-editor')).toContainText('ANC 240/µL');
  await opinionCard.getByRole('button', { name: '거부', exact: true }).click();
  await expect(opinionCard).toHaveCount(0);

  const savedState = () => page.evaluate(() => {
    const raw = localStorage.getItem('adr_browser_case_synthetic_numeric_confirm');
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    const pending = parsed.pendingProposals || [];
    const detail = pending.find((item: { id?: string }) => item.id === 'sp_numeric_detail_legacy');
    const opinion = pending.find((item: { id?: string }) => item.id === 'sp_numeric_opinion_legacy');
    return {
      detailApplied: detail?.applied === true,
      opinionRejected: opinion?.rejected === true,
      detailText: parsed.detail || '',
      opinionText: parsed.opinion || '',
    };
  });
  await expect.poll(savedState).toMatchObject({
    detailApplied: true,
    opinionRejected: true,
    detailText: '합성약 A 투여 후 발진. ANC 240/µL 확인.',
    opinionText: '기존 검토의견 ANC 420/µL.',
  });
  await page.screenshot({ path: info.outputPath('numeric-hold-confirm-1440.png') });
  expect(unexpected).toEqual([]);
});
