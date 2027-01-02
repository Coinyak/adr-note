import { expect, test } from '@playwright/test';
import { createBlankCase } from '../../src/data/seedCases';
import { prepare, seedSyntheticCase } from './support/workspaceHarness';

test('연도 질문에 한 번 답하면 연도 없는 날짜에 모두 들어가고 저장된다', async ({ page }, info) => {
  const unexpected = await prepare(page);
  const source = '2020-02-20 외래\n2021-02-25 외래\n12/28 합성약 A 시작. 1/1 발진.\n2022-03-20 외래';
  const question = '연도가 적히지 않은 날짜가 있습니다: 발진 발현일 1/1, 합성약 A 시작일 12/28. 몇 년 기록인가요?';
  await seedSyntheticCase(page, Object.assign(createBlankCase(), {
    id: 'synth_yearless', shortLabel: '합성 연도 질문', title: '합성 연도 질문', detail: source, rawEmr: source, lastStep: 3, isBlank: false,
    suspectRows: [{
      drug: '합성약 A', kpicQuery: '합성약 A', dose: '', doseNote: '', freq: '', interval: '',
      startDate: '12/28', endDate: '', indication: '', meddraCode: '', action: '', rechallenge: '', lot: '',
    }],
    adrRows: [{ term: '발진', meddra: '', startDate: '1/1', endDate: '', timeNote: '', outcome: '회복중', sae: '', action: '' }],
    editQuestionItems: [{
      id: 'q_year', question, slot: 'record_gap', status: 'open', derived: true,
      key: 'date-partial:adr:0:발진:startDate:1/1||suspect:0:합성약 a:startDate:12/28',
      options: [
        { label: '2022년', value: '2022년' }, { label: '2021년', value: '2021년' },
        { label: '원문 표기 유지(연도 미상)', value: '원문 표기 유지(연도 미상)', resolution: 'unknown' },
      ],
    }],
  }));

  await expect(page.getByLabel('이상반응 발현일 1')).toHaveValue('1/1');
  const rightPane = page.locator('#rightPane');
  await rightPane.getByRole('button', { name: /확인 질문 1건.*펼치기/ }).click();
  await page.screenshot({ path: info.outputPath('year-question.png') });
  await rightPane.locator('.edit-questions').getByRole('button', { name: '2021년' }).click();

  await expect(page.getByLabel('이상반응 발현일 1')).toHaveValue('2021-01-01');
  await expect(page.getByLabel('의심약 시작일 1')).toHaveValue('2020-12-28');
  await expect.poll(() => page.evaluate(() => {
    const saved = JSON.parse(localStorage.getItem('adr_browser_case_synth_yearless') ?? 'null');
    return [saved?.adrRows[0].startDate, saved?.suspectRows[0].startDate, saved?.editQuestionItems.length];
  })).toEqual(['2021-01-01', '2020-12-28', 0]);
  await page.screenshot({ path: info.outputPath('year-answered.png') });
  expect(unexpected).toEqual([]);
});
