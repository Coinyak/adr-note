import { expect, test } from 'vitest';
import { DEFAULT_REPORT_CONFIG } from '../data/seedCases';
import { indexEmrLocal, loadEmrIndexLocal, saveEmrIndexLocal } from '../domain/emrIndex';
import type { EmrIndexDocument } from '../types/emrIndex';
import { syncRawEmrIndex } from '../workspace/emrIndexSync';
import { repullEmrSpans } from '../workspace/ai/emrRepull';
import { runLongEmrPipeline } from '../workspace/ai/longEmrPipeline';
import { excludeSpan } from './support/excludeSpan';

/** 원문이 바뀌어 다시 인덱싱해도 평가자의 제외는 같은 내용의 문단에 남는다. 원문은 모두 합성이다. */
const OTHER = '2026-12-01 외래경과 작성과: 정형외과\n무릎 통증으로 물리치료 시행함.\n\n';
const DRUG = '2026-12-04 간호기록 작성과: 간호부\n합성정 10mg 복용 후 전신 발진 발생함.\n\n';
const ADDED = '2026-11-20 외래경과 작성과: 내과\n정기 방문. 혈압 조절 양호.\n\n';
const excludedTexts = (doc: EmrIndexDocument | null) => (doc?.spans ?? [])
  .filter((span) => doc?.curation.find((item) => item.spanId === span.spanId)?.pool === 'folded').map((span) => span.rawExcerpt.trim());
const excludeText = (raw: string, caseId: string, text: string, nth = 0) => {
  const doc = indexEmrLocal(raw, caseId);
  return saveEmrIndexLocal(excludeSpan(doc, doc.spans.filter((span) => span.rawExcerpt.includes(text))[nth].spanId));
};

test('앞에 문단이 추가돼도 제외가 풀리거나 다른 문단으로 밀리지 않는다', async () => {
  excludeText(OTHER + DRUG, 'carry_shift', '물리치료');
  const stamp = await syncRawEmrIndex('carry_shift', ADDED + OTHER + DRUG);
  expect(excludedTexts(loadEmrIndexLocal('carry_shift'))).toEqual([OTHER.trim()]);
  expect(stamp?.stats.foldedCount).toBe(1);
});

test('내용이 바뀐 문단에는 예전 제외를 붙이지 않고, 같은 문구가 반복되면 고른 것만 제외한다', async () => {
  excludeText(OTHER + DRUG, 'carry_edit', '물리치료');
  await syncRawEmrIndex('carry_edit', OTHER.replace('시행함', '시행 후 발진 발생함') + DRUG);
  expect(excludedTexts(loadEmrIndexLocal('carry_edit'))).toEqual([]);
  excludeText(OTHER + DRUG + DRUG, 'carry_repeat', '합성정', 1);
  await syncRawEmrIndex('carry_repeat', `${OTHER}${DRUG}${DRUG}${ADDED}`);
  expect(loadEmrIndexLocal('carry_repeat')?.curation.map((item) => item.pool === 'folded').filter(Boolean)).toHaveLength(1);
});

test('저장된 인덱스보다 원문이 새로워도 리뷰는 제외한 문단만 빼고 보낸다', async () => {
  const filler = Array.from({ length: 90 }, (_, index) => `2025-0${(index % 9) + 1}-10 외래경과 작성과: 내과\n${index}번째 정기 방문. 식사와 수면 양호하고 규칙적으로 걷기 운동 중이라고 함.\n\n`).join('');
  const doc = excludeText(OTHER + DRUG + filler, 'carry_review', '물리치료');
  const prompts: string[] = [];
  await runLongEmrPipeline({
    rawEmr: ADDED + OTHER + DRUG + filler, caseId: 'carry_review', reportConfig: DEFAULT_REPORT_CONFIG, doc,
    callAi: async (prompt, { stage }) => { if (stage === 'extract') prompts.push(prompt); return JSON.stringify({ opinion: '합성 의견', suspectRows: [{ drug: '합성정 10mg' }] }); },
  });
  expect(prompts[0]).toContain('합성정 10mg 복용 후 전신 발진 발생함.');
  expect(prompts[0]).not.toContain('물리치료');
});

test('먼저 시작한 리뷰의 재조회가 그 뒤에 한 제외를 되돌리지 않는다', async () => {
  const raw = OTHER + DRUG;
  const started = saveEmrIndexLocal(indexEmrLocal(raw, 'carry_late'));
  excludeText(raw, 'carry_late', '물리치료');
  const { hits } = await repullEmrSpans({ caseId: 'carry_late', query: '물리치료', rawText: raw, doc: started, skipExcluded: true });
  expect(hits).toEqual([]);
  expect(excludedTexts(loadEmrIndexLocal('carry_late'))).toEqual([OTHER.trim()]);
});
