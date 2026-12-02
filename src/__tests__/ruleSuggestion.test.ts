import { describe, expect, it } from 'vitest';
import {
  buildRuleSuggestionPrompt,
  extractDeterministicRuleSuggestions,
  filterUnsafeRuleSuggestions,
  isUnsafeGradeLockRule,
  parseRuleSuggestionsResponse,
  type RuleSuggestionCandidate,
} from '../utils/ruleSuggestion';

describe('ruleSuggestion', () => {
  it('extracts ending, sentence-count, conciseness, and criteria candidates from synthetic edit diff', () => {
    const before = [
      '오구멘틴은 투여 후 발진이 발생하여 WHO-UMC Probable(상당함)로 판단된다.',
      '록소프로펜도 병용 투약되었으나 관련 기여도는 제한적이어서 Possible(가능함)로 판단된다.',
      '환자 경과상 중단 후 상세 기록은 추후 보완이 필요할 수 있다고 판단된다.',
    ].join(' ');
    const after =
      '오구멘틴과 록소프로펜을 동시 중단하여 기여도 구분 한계를 확인하며, 중단 후 호전 여부 미상 사유로 Possible(가능함) 수준을 유지하고 재투여 이력은 미시행으로 평가합니다.';

    const candidates = extractDeterministicRuleSuggestions(before, after);
    const rules = candidates.map((c) => c.rule);

    expect(candidates.some((c) => c.kind === 'style' && c.rule.includes('평가합니다.'))).toBe(true);
    expect(candidates.some((c) => c.kind === 'style' && c.rule.includes('1문장'))).toBe(true);
    expect(candidates.some((c) => c.kind === 'criteria' && c.rule.includes('동시'))).toBe(true);
    expect(candidates.some((c) => c.kind === 'criteria' && c.rule.includes('미상'))).toBe(true);
    expect(rules.some((r) => r.includes('재투여'))).toBe(true);
  });

  it('rejects grade-locking rules and patient/date identifiers while keeping safe general rules', () => {
    expect(isUnsafeGradeLockRule('오구멘틴은 항상 확실함(Certain)으로 판정한다.')).toBe(true);
    expect(isUnsafeGradeLockRule('All cephalosporins must always rate Probable.')).toBe(true);
    expect(isUnsafeGradeLockRule('김가명 환자의 기록만 예외 처리한다.', ['김가명'])).toBe(true);
    expect(isUnsafeGradeLockRule('2025-10-20 검사치만 반영한다.')).toBe(true);
    expect(isUnsafeGradeLockRule('등록번호 12345678 기준으로 분류한다.')).toBe(true);

    const safeEnding = '검토의견의 마지막 문장을 "평가합니다."로 끝냅니다.';
    const safeCriteria = '두 약을 동시에 중단했다면 어느 약의 중단 효과인지 구분 가능 여부를 설명합니다.';
    expect(isUnsafeGradeLockRule(safeEnding, ['김가명'])).toBe(false);
    expect(isUnsafeGradeLockRule(safeCriteria, ['김가명'])).toBe(false);

    const mixed: RuleSuggestionCandidate[] = [
      { id: '1', kind: 'criteria', rule: '세파졸린은 무조건 Certain으로 고정한다.', rationale: 'unsafe', source: 'ai' },
      { id: '2', kind: 'style', rule: safeEnding, rationale: 'safe style', source: 'ai' },
      { id: '3', kind: 'criteria', rule: safeCriteria, rationale: 'safe criteria', source: 'ai' },
      { id: '4', kind: 'criteria', rule: safeCriteria, rationale: 'dup', source: 'ai' },
    ];
    const filtered = filterUnsafeRuleSuggestions(mixed, ['김가명']);
    expect(filtered).toHaveLength(2);
    expect(filtered.map((c) => c.rule)).toEqual([safeEnding, safeCriteria]);
  });

  it('parses fenced adr-rule-suggestions JSON and filters unsafe items', () => {
    const prompt = buildRuleSuggestionPrompt({
      beforeOpinion: '기존 검토의견 판단된다.',
      afterOpinion: '동시 중단 약물 구분 한계를 확인하고 평가합니다.',
      drugNames: ['오구멘틴', '록소프로펜'],
    });
    expect(prompt.system).toContain('adr-rule-suggestions');
    expect(prompt.user).toContain('오구멘틴');

    const reply = [
      '여기는 설명입니다.',
      '```adr-rule-suggestions',
      JSON.stringify({
        suggestions: [
          {
            kind: 'criteria',
            rule: '오구멘틴은 항상 확실함 등급으로 고정한다.',
            rationale: '위험 규칙',
          },
          {
            kind: 'criteria',
            rule: '동시 중단한 약물의 기여도 구분 가능 여부를 설명에 포함합니다.',
            rationale: '임상 근거 확인 질문',
          },
          {
            kind: 'style',
            rule: '검토의견의 마지막 문장을 "평가합니다."로 끝냅니다.',
            rationale: '종결 어미 통일',
          },
          {
            kind: 'style',
            rule: '김가명 환자의 10월 20일 기록은 생략합니다.',
            rationale: 'PHI/날짜 누출',
          },
        ],
      }),
      '```',
    ].join('\n');

    const parsed = parseRuleSuggestionsResponse(reply, ['김가명']);
    expect(parsed).toHaveLength(2);
    expect(parsed.map((c) => c.kind)).toEqual(['criteria', 'style']);
    expect(parsed[0].rule).toContain('동시 중단한 약물');
    expect(parsed[1].rule).toContain('평가합니다.');
  });
});
