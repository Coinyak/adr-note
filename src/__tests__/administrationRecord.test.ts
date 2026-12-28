import { describe, expect, test } from 'vitest';
import { REVIEW_DRUG_TABLE_RULES, DRUG_TABLE_RULES } from '../constants/drugTableRules';
import { createBlankCase, DEFAULT_REPORT_CONFIG } from '../data/seedCases';
import { EXPOSURE_FIELD } from '../domain/causalityScoring';
import { indexEmrLocal } from '../domain/emrIndex';
import { verifySpanConTextGuard } from '../domain/verification/spanGuard';
import { buildReportSystemPrompt } from '../utils/chatPrompt';
import { buildStepAPrompt, buildStepCPrompt } from '../utils/promptStages';

/** 처방과 실제 투여를 구분한다. 약 이름과 기록은 모두 합성이다. */
function notice(source: string, drug: string, quote: string): string {
  const { spans, annotations } = indexEmrLocal(source, 'given');
  const spanId = spans.find((span) => span.rawExcerpt.includes(quote))?.spanId ?? '';
  const { ok, violations } = verifySpanConTextGuard({ suspectRows: [{ drug, evidenceSpans: [{ spanId, quote }] }], spans, annotations });
  expect(ok).toBe(true);
  return violations.map((item) => item.message).join();
}
const ASK = (drug: string) => `원문을 확인해 주세요. 투약 여부: ${drug}.`;

describe('처방 목록의 투여 표시', () => {
  const table = (mark: string) => [
    '2026-04-27 입원경과 작성과: 내과', '- 04-27 synthalpha start, synthbeta start', '',
    '정규 오더 >',
    `(1) Synthalpha HCl 300mg cap 1 cap [P.O] 1일 2회 식사직후에 복용하세요  ${mark}`,
    '(2) Synthbeta 10mg tab 1 tab [P.O] 1일 1회 아침 식전에 복용하세요  D1\t08:00/Y(간호사)',
  ].join('\n');

  test('투여 표시(/Y)가 있는 약은 처방 줄만 인용해도 묻지 않는다', () => {
    expect(notice(table('D1\t18:00/Y(간호사)'), 'Synthalpha HCl 300mg cap', '(1) Synthalpha HCl 300mg cap 1 cap')).toBe('');
  });

  test('미투여 표시(/X)만 있는 약은 경과기록에 start라고 적혀 있어도 묻는다', () => {
    expect(notice(table('D1\t18:00/X(간호사)'), 'Synthalpha HCl 300mg cap', '(1) Synthalpha HCl 300mg cap 1 cap')).toBe(ASK('Synthalpha HCl 300mg cap'));
  });

  test('투여 표시가 줄바꿈으로 떨어져 나가도 윗줄 약의 기록으로 본다', () => {
    const source = '2026-04-27 입원경과\n[처방] synthalpha 1g IV\n   09:00/Y(김OO)\n   21:00/Y(박OO)\n[처방] synthbeta 40mg IV\n   09:00/X(김OO)';
    expect(notice(source, 'synthalpha', '[처방] synthalpha 1g IV')).toBe('');
    expect(notice(source, 'synthbeta', '[처방] synthbeta 40mg IV')).toBe(ASK('synthbeta'));
  });

  test('한 번이라도 투여했으면 다른 시각의 미투여 때문에 묻지 않는다', () => {
    expect(notice(table('D1\t08:00/X(간호사), 18:00/Y(간호사)'), 'Synthalpha HCl', '(1) Synthalpha HCl 300mg cap 1 cap')).toBe('');
  });
});

describe('줄 머리표가 처방인 기록', () => {
  const ORDER = '[처방 11:00] synthalpha 10mg IV once';
  const chart = (...lines: string[]) => ['2026-05-14 응급실 방문. 구역.', ORDER, ...lines].join('\n');
  const GIVEN_OTHER = '[간호 11:10] synthbeta 20mg IV 투여함.';

  test('시각과 경로가 적힌 처방을 투여 기록으로 읽지 않고, 다른 약만 투여 기록이 있으면 묻는다', () => {
    const [span] = indexEmrLocal(ORDER, 'line').spans;
    expect(indexEmrLocal(ORDER, 'line').annotations[0].adminStatus).toBe('ordered_only');
    expect(span.rawExcerpt).toBe(ORDER);
    expect(notice(chart(GIVEN_OTHER), 'synthalpha', ORDER)).toBe(ASK('synthalpha'));
  });

  test.each([
    ['인용하지 않은 줄에 투여 기록이 있다', [GIVEN_OTHER, '[간호 11:15] synthalpha 10mg IV 투여함.']],
    ['먹었다는 환자의 말이 있다', [GIVEN_OTHER, '환자가 synthalpha 먹고 나서 가렵다고 함.']],
    ['쓰다가 중단한 기록이 있다', [GIVEN_OTHER, '[경과 13:00] synthalpha 중단.']],
    ['투약기록에 약 이름과 시각만 적혀 있다', ['', '투약기록', '09:00 synthbeta 20mg 투여함', '09:10 synthalpha 10mg IV 김OO']],
    ['미투여 뒤 다른 시각에 투여한 기록이 있다', [GIVEN_OTHER, '[처방 18:00] synthalpha 10mg IV 18:00/X(김OO)', '21:10 synthalpha 투여 중 발진 관찰.']],
    ['처방 줄에 주입을 시작했다고 이어 적었다', [GIVEN_OTHER, '[처방] synthalpha 10mg IV → 14:10 주입 시작']],
    ['다른 약을 주지 않았다는 기록뿐이다', ['09:00 synthbeta 40mg IV not given']],
    ['투여 기록이 아예 없는 원문이다', ['[간호 12:20] 안절부절못함.']],
    ['다른 약의 투여 기록이 다른 날짜에만 있다', ['', '2026-01-02 외래 간호기록', '10:00 synthbeta 투여함.']],
  ])('%s: 묻지 않는다', (_label, lines) => expect(notice(chart(...lines), 'synthalpha', ORDER)).toBe(''));

  test.each([
    '투여하지 않음.', '미투여함.', '투여 못 함.', '투여 보류함.', '복용 거부함.', '투약 취소함.', '투여 예정.',
  ])('쓰지 않았다는 말은 투여 기록으로 세지 않는다: synthalpha %s', (words) => {
    expect(notice(chart(GIVEN_OTHER, `[간호 11:20] synthalpha ${words}`), 'synthalpha', ORDER)).toBe(ASK('synthalpha'));
  });

  test.each(['보류', 'hold', '거부', '누락', '취소'])('투약기록에 약 이름과 함께 %s라고만 적혀 있어도 묻는다', (word) => {
    const source = `2026-05-14 입원경과\n\n정규 오더 >\n(1) Synthalpha 10mg tab 1일 1회\n(2) Synthbeta 10mg tab 1일 1회  08:00/Y(간호사)\n\n투약기록\n11:20 Synthalpha ${word}`;
    expect(notice(source, 'Synthalpha', '(1) Synthalpha 10mg tab')).toBe(ASK('Synthalpha'));
  });

  test('투여 시 발진이 났다는 기록은 쓴 것으로 본다', () => {
    expect(notice(chart(GIVEN_OTHER, '[간호 11:20] synthalpha 투여 시 발진 관찰.'), 'synthalpha', ORDER)).toBe('');
  });

  test.each([
    ['Sodium bicarbonate', 'Sodium chloride 100mL', true], ['Insulin glargine', 'Insulin aspart 4U', true], ['Vancomycin HCl', 'vancomycin 1g', false],
  ])('%s 처방 뒤 %s 투여: 줄여 적은 이름만 같은 약으로 본다', (drug, given, asked) => {
    const source = `2026-05-14\n\n정규 오더 >\n(1) ${drug} 20mL\n\n간호일지\n11:10 ${given} 투여함.`;
    expect(notice(source, drug, `(1) ${drug} 20mL`)).toBe(asked ? ASK(drug) : '');
  });

  test('AI가 처방 줄에 없는 이름을 적으면 찾을 수 없으므로 묻지 않는다', () => {
    expect(notice(chart(GIVEN_OTHER), '신타감마', ORDER)).toBe('');
  });

  test('인용이 없는 짧은 원문의 답도 원문에서 찾아 같은 기준으로 묻는다', () => {
    const uncited = (source: string) => {
      const { spans, annotations } = indexEmrLocal(source, 'uncited');
      return verifySpanConTextGuard({ suspectRows: [{ drug: 'synthalpha' }], spans, annotations }).violations.map((item) => item.message).join();
    };
    expect(uncited(chart(GIVEN_OTHER))).toBe(ASK('synthalpha'));
    expect(uncited(chart(GIVEN_OTHER, '[간호 11:15] synthalpha 10mg IV 투여함.'))).toBe('');
    expect(uncited(chart('[간호 12:20] 안절부절못함.'))).toBe('');
  });

  test('무관한 본문이 늘어나도 판정이 같다', () => {
    const extra = ['[간호 15:00] active하게 움직임. report 작성함.', '식사 절반 섭취함.'];
    expect(notice(chart(GIVEN_OTHER, ...extra), 'synthalpha', ORDER)).toBe(ASK('synthalpha'));
    expect(notice(chart(...extra), 'synthalpha', ORDER)).toBe('');
  });
});

test.each([
  ['14:00 active bleeding 없음. report 작성함.', 'unknown'],
  ['처방받은 약 10:00 복용함.', 'administered'],
  ['<Order> 10:00 Synthalpha 1g IV q12h', 'ordered_only'],
  ['[처방 10:00] Synthalpha 1g IV\n[간호 10:30] 연결 부위 이상 없음.', 'unknown'],
  ['[간호 10:30] Synthalpha 1g IV 투여함.', 'administered'],
] as const)('투여 상태 분류: %s → %s', (line, status) => {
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
