import { describe, expect, test } from 'vitest';
import { createBlankCase, DEFAULT_REPORT_CONFIG } from '../data/seedCases';
import { parseAdrUpdateResponse } from '../utils/adrResponseParser';
import { buildReportSystemPrompt } from '../utils/chatPrompt';
import { DRUG_LIST_RULE, REPORTED_DRUG_LIST_RULE, splitDrugRoles } from '../utils/drugRoleRows';
import { buildStepAPrompt } from '../utils/promptStages';
import { normalizeStepAExtraction } from '../workspace/ai/longEmrPipelineSupport';
import { attachReplyEvidenceSpans } from '../workspace/ai/reviewReplySpans';
import { parseReviewMeddraTermsFromReply } from '../workspace/meddraReviewExtraction';

const names = (rows: ReadonlyArray<{ drug: string }>) => rows.map((row) => row.drug);

describe('긴 원문의 약 목록을 AI가 고른 역할대로 두 표로 나눈다', () => {
  const reply = {
    adrRows: [{ term: '합성 반응' }],
    drugRows: [
      { drug: '합성약 A', reported: '예', causeBasis: '없음', role: 'suspect', dose: '5mg', rechallenge: '모름', note: '보고됨' },
      { drug: '합성약 B', causeBasis: '시작 사흘 뒤 발현', role: ' Suspect ', startDate: '2026-05-01' },
      { drug: '합성약 C', causeBasis: '없음', role: 'concomitant', dose: '10mg', note: '5년째 복용' },
    ],
  };

  test('역할을 다시 판정하지 않고, 판단에만 쓴 칸은 표에 남기지 않는다', () => {
    const rows = normalizeStepAExtraction(reply);
    expect(names(rows.suspectRows)).toEqual(['합성약 A', '합성약 B']);
    expect(names(rows.concomRows)).toEqual(['합성약 C']);
    expect(rows.suspectRows[0]).toMatchObject({ dose: '5mg', rechallenge: '모름' });
    expect(rows.concomRows[0]).toMatchObject({ dose: '10mg', note: '5년째 복용' });
    expect(JSON.stringify(rows)).not.toMatch(/reported|causeBasis|"role"/);
  });

  test('역할을 알 수 없는 약도 버리지 않고 병용약에 둔다', () => {
    const rows = normalizeStepAExtraction({ drugRows: [{ drug: '합성약 D' }, null, '합성약 E'] });
    expect([names(rows.suspectRows), names(rows.concomRows)]).toEqual([[], ['합성약 D']]);
  });

  test('두 표로 나눠 보낸 답도 그대로 읽는다', () => {
    const parsed = { suspectRows: [{ drug: '합성약 A' }], concomRows: [{ drug: '합성약 C' }] };
    expect(splitDrugRoles(parsed)).toBe(parsed);
    const mixed = normalizeStepAExtraction({ ...parsed, drugRows: [{ drug: '합성약 B', role: 'suspect' }] });
    expect([names(mixed.suspectRows), names(mixed.concomRows)]).toEqual([['합성약 B', '합성약 A'], ['합성약 C']]);
  });
});

test('답 전체를 답 형식 이름의 칸에 넣어 보내도 표를 비우지 않는다', () => {
  const answer = { adrRows: [{ term: '발진' }], meddraTerms: [{ source: '발진' }], drugRows: [
    { drug: 'amoxicillin 500mg', role: 'suspect', startDate: '2026-03-05', evidenceSpans: [{ spanId: 'S0001', quote: 'amoxicillin 복용' }] },
    { drug: 'amlodipine 5mg', role: 'concomitant' },
  ] };
  const reply = `\`\`\`adr-update\n${JSON.stringify({ questions: [], 'adr-update': answer })}\n\`\`\``;
  const parsed = parseAdrUpdateResponse(reply);
  if (!parsed.ok) throw new Error('답을 읽지 못했습니다.');
  expect([names(parsed.data.suspectRows ?? []), names(parsed.data.concomRows ?? [])]).toEqual([['amoxicillin 500mg'], ['amlodipine 5mg']]);
  expect(parsed.data.adrRows?.[0].term).toBe('발진');
  attachReplyEvidenceSpans(parsed, reply);
  expect(parsed.data.suspectRows?.[0]).toMatchObject({ evidenceSpans: [{ quote: 'amoxicillin 복용' }] });
  expect(names(normalizeStepAExtraction({ 'adr-update': answer }).suspectRows)).toEqual(['amoxicillin 500mg']);
  expect(parseReviewMeddraTermsFromReply(reply)).toEqual([{ source: '발진' }]);
  // 다른 이름의 칸은 답이라고 짐작하지 않는다.
  expect(normalizeStepAExtraction({ draft: answer }).suspectRows).toEqual([]);
});

test.each([
  ['긴 원문', buildStepAPrompt({ spans: [] }), DRUG_LIST_RULE, '{"patient"', ['"causeBasis"', '"role"']],
  ['짧은 원문', buildReportSystemPrompt({ history: '', scope: 'review', reportConfig: DEFAULT_REPORT_CONFIG, userRefs: [], pathBCases: [], curCase: createBlankCase() }), REPORTED_DRUG_LIST_RULE, '```adr-update', ['"reported"', '"causeBasis"', '"role"']],
])('%s의 리뷰는 약을 한 목록에 적고 판단 근거를 역할보다 먼저 적게 한다', (_label, prompt, rule, start, fields) => {
  expect(prompt.split(rule)).toHaveLength(2);
  const example = prompt.slice(prompt.lastIndexOf(start));
  const order = ['"drugRows"', ...fields, '"dose"'].map((key) => example.indexOf(key));
  expect(order.every((at) => at > 0)).toBe(true);
  expect([...order].sort((a, b) => a - b)).toEqual(order);
  expect(example).not.toMatch(/"(?:suspect|concom)Rows"/);
});

test('긴 원문의 답 예시는 그대로 읽히는 JSON이다', () => {
  const prompt = buildStepAPrompt({ spans: [] });
  expect(() => JSON.parse(prompt.slice(prompt.lastIndexOf('{"patient"')))).not.toThrow();
});

test('짧은 원문의 답도 역할대로 두 표에 넣고, 교정은 전처럼 두 표로 받는다', () => {
  const reply = JSON.stringify({ opinion: '합성 의견', drugRows: [
    { drug: '합성약 A', reported: '예', causeBasis: '없음', role: 'suspect', action: '용량변경없음', rechallenge: '모름' },
    { drug: '합성약 C', reported: '아니오', causeBasis: '없음', role: 'concomitant', note: '5년째 복용' },
  ] });
  const parsed = parseAdrUpdateResponse(`\`\`\`adr-update\n${reply}\n\`\`\``);
  if (!parsed.ok) throw new Error('답을 읽지 못했습니다.');
  expect(names(parsed.data.suspectRows ?? [])).toEqual(['합성약 A']);
  expect(names(parsed.data.concomRows ?? [])).toEqual(['합성약 C']);
  // AI가 인용을 함께 보내면 나눈 표의 행에 붙인다.
  const quoted = reply.replace('"role":"suspect"', '"role":"suspect","evidenceSpans":[{"spanId":"S0001","quote":"합성약 A 복용"}]');
  attachReplyEvidenceSpans(parsed, quoted);
  expect(parsed.data.suspectRows?.[0]).toMatchObject({ evidenceSpans: [{ spanId: 'S0001', quote: '합성약 A 복용' }] });
  const edit = buildReportSystemPrompt({ history: '', scope: 'edit', reportConfig: DEFAULT_REPORT_CONFIG, userRefs: [], pathBCases: [], curCase: createBlankCase() });
  expect(edit).toContain('"suspectRows"');
  expect(edit).not.toContain('drugRows');
});
