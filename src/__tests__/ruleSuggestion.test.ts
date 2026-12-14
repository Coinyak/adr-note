import { describe, expect, it } from 'vitest';
import {
  buildLongTextRuleExtractionPrompt,
  buildRuleSuggestionPrompt,
  extractDeterministicRuleSuggestions,
  filterUnsafeRuleSuggestions,
  isUnsafeGradeLockRule,
  parseLongTextRuleExtractionResponse,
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

  it('builds the long-text extraction prompt with safety constraints and existing rule context', () => {
    const prompt = buildLongTextRuleExtractionPrompt({
      sourceText: '합성 과거 검토의견: 중단 후 호전 여부가 확인되지 않으면 미상으로 표시한다.',
      existingCriteria: '병용약 감별 근거를 함께 적는다.',
      existingStyleRules: ['마지막 문장은 "평가합니다."로 끝낸다.'],
    });

    expect(prompt.system).toContain('adr-rule-extraction');
    expect(prompt.system).toContain('Certain/Probable/Possible');
    expect(prompt.system).toContain('환자 이름');
    expect(prompt.system).toContain('구체적 날짜');
    expect(prompt.user).toContain('병용약 감별 근거를 함께 적는다.');
    expect(prompt.user).toContain('마지막 문장은 "평가합니다."로 끝낸다.');
    expect(prompt.user).toContain('합성 과거 검토의견');
  });

  it('does not truncate user-authored long text or limit extracted candidates', () => {
    const tailMarker = 'SYNTHETIC_RULE_SOURCE_TAIL_AFTER_TWENTY_THOUSAND_CHARS';
    const sourceText = `${'합성 규칙 원문 '.repeat(2200)}${tailMarker}`;
    const prompt = buildLongTextRuleExtractionPrompt({ sourceText });
    expect(prompt.user).toContain(tailMarker);
    expect(prompt.user).not.toContain('이하 생략');
    expect(prompt.user).not.toMatch(/최대\s*\d+개/);
  });

  it('parses long-text criteria/style candidates, reports excluded unsafe items, and keeps a valid ending', () => {
    const reply = [
      '설명입니다.',
      '```adr-rule-extraction',
      JSON.stringify({
        criteria: [
          {
            rule: '스타틴 근육통은 무조건 Probable로 판정한다.',
            rationale: '등급 고정 규칙',
          },
          {
            rule: '중단 후 호전 여부가 확인되지 않으면 미상으로 표시한다.',
            rationale: '근거 확인 원칙',
          },
          {
            rule: '2026-12-01 이후 기록만 반영한다.',
            rationale: '구체 날짜 포함',
          },
          {
            rule: '김가명 환자의 기록은 제외한다.',
            rationale: '환자 실명 포함',
          },
        ],
        style: [
          {
            rule: '검토의견의 마지막 문장은 "평가합니다."로 끝낸다.',
            rationale: '종결 어미',
          },
          {
            rule: '검토의견은 3문장 이내로 간결하게 작성한다.',
            rationale: '분량 제한',
          },
        ],
        ending: 'polite',
      }),
      '```',
    ].join('\n');

    const result = parseLongTextRuleExtractionResponse(reply, ['김가명']);

    expect(result.candidates).toHaveLength(3);
    expect(result.candidates.map((item) => item.kind)).toEqual(['criteria', 'style', 'style']);
    expect(result.candidates[0].rule).toContain('미상으로 표시');
    expect(result.excludedCount).toBe(3);
    expect(result.excludedReasons).toEqual(expect.arrayContaining([
      expect.stringContaining('인과성 등급'),
      expect.stringContaining('날짜'),
      expect.stringContaining('환자 실명'),
    ]));
    expect(result.ending).toBe('polite');
  });

  it('returns an empty long-text result for a reply without parseable JSON', () => {
    const result = parseLongTextRuleExtractionResponse('설명만 있고 JSON은 없습니다.');
    expect(result).toEqual({ candidates: [], excludedCount: 0, excludedReasons: [] });
  });

  it('deduplicates repeated candidates silently without counting them as safety exclusions', () => {
    const reply = [
      '```adr-rule-extraction',
      JSON.stringify({
        criteria: [
          { rule: '병용약 감별 근거를 함께 적는다.', rationale: '첫 번째' },
          { rule: '병용약  감별  근거를 함께 적는다.', rationale: '공백만 다른 중복' },
          { rule: '2026-12-01 이후 기록만 반영한다.', rationale: '구체 날짜 포함' },
        ],
        style: [
          { rule: '검토의견의 마지막 문장은 "평가합니다."로 끝낸다.', rationale: '종결 어미' },
          { rule: '검토의견의 마지막 문장은 "평가합니다."로 끝낸다.', rationale: '완전 중복' },
        ],
      }),
      '```',
    ].join('\n');

    const result = parseLongTextRuleExtractionResponse(reply);

    expect(result.candidates).toHaveLength(2);
    expect(result.excludedCount).toBe(1);
    expect(result.excludedReasons).toEqual(['구체적인 날짜가 포함되어 있습니다.']);
  });
});
