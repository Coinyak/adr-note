import { describe, expect, test } from 'vitest';
import { DRUG_TABLE_RULES, REVIEW_DRUG_TABLE_RULES } from '../constants/drugTableRules';
import { createBlankCase, DEFAULT_REPORT_CONFIG } from '../data/seedCases';
import { EXPOSURE_FIELD } from '../domain/causalityScoring';
import { indexEmrLocal } from '../domain/emrIndex';
import { verifySpanConTextGuard } from '../domain/verification/spanGuard';
import { buildReportSystemPrompt } from '../utils/chatPrompt';
import { buildStepAPrompt, buildStepCPrompt } from '../utils/promptStages';

/** 처방과 실제 투여를 구분한다. 약 이름과 기록은 모두 합성이다. */
function notice(source: string, drug: string, quote?: string): string {
  const { spans, annotations } = indexEmrLocal(source, 'marks');
  const spanId = spans.find((span) => quote && span.rawExcerpt.includes(quote))?.spanId;
  const row = { drug, ...(spanId ? { evidenceSpans: [{ spanId, quote }] } : {}) };
  const { ok, violations } = verifySpanConTextGuard({ suspectRows: [row], spans, annotations });
  expect(ok).toBe(true);
  return violations.map((item) => item.message).join();
}
const ASK = (drug: string) => `원문을 확인해 주세요. 투약 여부: ${drug}.`;
const LINE = '(1) Synthalpha HCl 300mg cap 1 cap';
const order = (day: string, mark: string) => `${day} 입원경과 작성과: 내과\n\n정규 오더 >\n${LINE} [P.O] 1일 2회 식사직후에 복용하세요  ${mark}`;

describe('처방 목록의 투여 표시', () => {
  test.each([
    ['투여 표시가 있다', order('2026-04-27', 'D1\t18:00/Y(간호사)'), ''],
    ['표시가 없다', order('2026-04-27', ''), ''],
    ['미투여 표시만 있다', order('2026-04-27', 'D1\t08:00/X(간호사), 18:00/X(간호사)'), ASK('Synthalpha HCl 300mg cap')],
    ['미투여 뒤에 투여했다', order('2026-04-27', 'D1\t08:00/X(간호사), 18:00/Y(간호사)'), ''],
    ['인용하지 않은 다른 날에 투여했다', `${order('2026-04-27', 'D1\t18:00/X(간호사)')}\n\n${order('2026-04-28', 'D2\t08:00/Y(간호사)')}`, ''],
  ])('%s', (_label, source, expected) => {
    expect(notice(source, 'Synthalpha HCl 300mg cap', LINE)).toBe(expected);
    // 짧은 원문의 답에는 인용이 없다. 같은 표시를 같은 뜻으로 읽는다.
    expect(notice(source, 'Synthalpha HCl 300mg cap')).toBe(expected);
  });

  test('다른 약의 미투여 표시로 묻지 않는다', () => {
    const source = `${order('2026-04-27', 'D1\t18:00/Y(간호사)')}\n(2) Synthbeta 10mg tab  D1\t08:00/X(간호사)`;
    expect(notice(source, 'Synthalpha HCl 300mg cap', LINE)).toBe('');
    expect(notice(source, 'Synthbeta 10mg tab')).toBe(ASK('Synthbeta 10mg tab'));
  });

  test('표시 없이 서술만 있는 기록의 뜻은 앱이 짐작하지 않는다', () => {
    const source = '2026-05-14 응급실 방문.\n[처방 11:00] synthalpha 10mg IV once\n[간호 11:10] synthbeta 20mg IV 투여함.';
    expect(notice(source, 'synthalpha', '[처방 11:00] synthalpha 10mg IV once')).toBe('');
  });
});

test.each([
  ['[처방 14:00] synthalpha 10mg IV once', 'unknown'],
  ['14:00 active bleeding 없음. report 작성함.', 'unknown'],
  ['[간호 10:30] synthalpha 1g IV 투여함.', 'administered'],
] as const)('시각과 투여 경로만으로 투여했다고 보지 않는다: %s → %s', (line, status) => {
  expect(indexEmrLocal(line, 'status').annotations[0].adminStatus).toBe(status);
});

test('짧은 원문과 긴 원문의 평가가 처방·투여 구분과 의심약 추가 기준을 한 번씩 받는다', () => {
  const rule = '처방과 처방 시각은 근거가 아니다';
  const extra = '원인으로 판단한 약은 suspectRows에 함께 적는다';
  const short = buildReportSystemPrompt({ history: '', scope: 'review', reportConfig: DEFAULT_REPORT_CONFIG, userRefs: [], pathBCases: [], curCase: createBlankCase() });
  const opinion = buildStepCPrompt({ rows: {}, officialContext: '', reportConfig: DEFAULT_REPORT_CONFIG });
  for (const prompt of [short, opinion]) {
    expect(prompt.split(rule)).toHaveLength(2);
    // 실제로 쓴 근거를 점검 문항보다 먼저 적게 한다.
    const example = prompt.slice(prompt.lastIndexOf(EXPOSURE_FIELD));
    expect(example.indexOf('korItems')).toBeGreaterThan(0);
    expect(example.indexOf('naranjoItems')).toBeGreaterThan(example.indexOf('korItems'));
  }
  for (const prompt of [short, buildStepAPrompt({ spans: [] })]) expect(prompt.split(extra)).toHaveLength(2);
  expect(REVIEW_DRUG_TABLE_RULES).toContain(extra);
  // 교정은 원인을 새로 평가하지 않으므로 의심약을 더하지 않는다.
  expect(DRUG_TABLE_RULES).not.toContain(extra);
});
