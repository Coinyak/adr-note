import { countOpinionMetrics, suggestEndingRuleFromDiff } from './opinionStyle';

export type SuggestedRuleKind = 'style' | 'criteria';

export interface RuleSuggestionCandidate {
  id: string;
  kind: SuggestedRuleKind;
  rule: string;
  rationale: string;
  source: 'deterministic' | 'ai';
}

const GRADE_WORDS_RE =
  /\b(certain|probable|likely|possible|unlikely|conditional|unassessable|unclassified|definite)\b|(확실함|상당히\s*확실함|상당함|개연성|가능함|가능성\s*적음|관련성\s*낮음|평가\s*곤란|평가\s*불가|평가불가|미평가|(?:확실|가능)(?=\s*(?:으로|로)\s*(?:판정|분류|고정|처리|지정|유지|평가|간주|확정)))/i;
const GRADE_UNCONDITIONAL_RE =
  /(항상|무조건|고정|일괄|자동으로|예외\s*없이|반드시|모든|전부|전체|\b(?:always|must|automatically|unconditionally|without\s+exception|lock(?:ed|ing)?|fix(?:ed)?|force[ds]?|pin(?:ned)?)\b)/i;
const GRADE_ASSIGN_ACTION_RE =
  /(고정|지정|일괄\s*(?:판정|분류|처리|적용|지정)|(?:으로|로)\s*(?:판정|분류|고정|처리|지정|유지|평가|간주|확정)|\b(?:rate[ds]?|classif(?:y|ied)|mark(?:ed)?|set|assign(?:ed)?|treat(?:ed)?|lock(?:ed|ing)?|fix(?:ed)?|force[ds]?|pin(?:ned)?)\b)/i;
const GRADE_CONDITION_RE = /(?:이면|하면|되면|라면|으면|경우|때\s|때는|때,|\bif\b|\bwhen\b)/i;
const GENERIC_GRADE_LOCK_RE =
  /(?:(?:등급|인과성|\bcausality\b|\bgrade\b)[^.\n]{0,24}(?:고정|일괄\s*(?:지정|판정|분류|처리|적용)|무조건\s*(?:지정|판정|분류|처리|적용|고정)|항상\s*(?:같은|동일한)\s*등급|\blocked?\b)|\b(?:lock|fix|force|pin)(?:ed|ing)?\s+(?:the\s+)?(?:causality\s+)?(?:grade|rating|classification)\b)/i;
const SPECIFIC_DATE_RE =
  /(?:\b\d{4}[-./]\d{1,2}[-./]\d{1,2}\b|\d{4}\s*년\s*\d{1,2}\s*월|\d{1,2}\s*월\s*\d{1,2}\s*일)/;
const IDENTIFIER_NUMBER_RE = /(?:\b\d{6,}\b|\d{6}\s*-\s*\d{7})/;

export const LONG_TEXT_RULE_MIN_CHARS = 80;

export type SuggestedEnding = 'concise' | 'polite';

export interface ExcludedRuleSuggestion {
  kind: SuggestedRuleKind;
  rule: string;
  reason: string;
}

export interface RuleSuggestionFilterReport {
  accepted: RuleSuggestionCandidate[];
  excluded: ExcludedRuleSuggestion[];
}

export interface LongTextRuleExtractionResult {
  candidates: RuleSuggestionCandidate[];
  excludedCount: number;
  excludedReasons: string[];
  ending?: SuggestedEnding;
}

function normalizeRuleText(rule: string): string {
  return rule.replace(/\s+/g, ' ').trim();
}

function stableCandidateId(prefix: string, kind: SuggestedRuleKind, rule: string, idx: number): string {
  const clean = normalizeRuleText(rule)
    .replace(/[^a-zA-Z0-9가-힣]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return `${prefix}-${kind}-${idx}-${clean || 'rule'}`;
}

export function getUnsafeRuleReason(rule: string, patientNames: string[] = []): string | null {
  const trimmed = normalizeRuleText(rule);
  if (trimmed.length < 4) return '규칙 내용이 너무 짧습니다.';
  if (SPECIFIC_DATE_RE.test(trimmed)) return '구체적인 날짜가 포함되어 있습니다.';
  if (IDENTIFIER_NUMBER_RE.test(trimmed)) return '등록번호 같은 긴 숫자가 포함되어 있습니다.';

  for (const name of patientNames) {
    const cleanName = name.trim();
    if (cleanName.length >= 2 && trimmed.toLowerCase().includes(cleanName.toLowerCase())) {
      return '환자 실명이 포함되어 있습니다.';
    }
  }

  if (
    GRADE_WORDS_RE.test(trimmed)
    && GRADE_ASSIGN_ACTION_RE.test(trimmed)
    && (GRADE_UNCONDITIONAL_RE.test(trimmed) || !GRADE_CONDITION_RE.test(trimmed))
  ) {
    return '특정 약물·증상의 인과성 등급을 고정합니다.';
  }

  if (GENERIC_GRADE_LOCK_RE.test(trimmed)) {
    return '인과성 등급을 고정합니다.';
  }

  return null;
}

export function isUnsafeGradeLockRule(rule: string, patientNames: string[] = []): boolean {
  return getUnsafeRuleReason(rule, patientNames) !== null;
}

export function filterRuleSuggestionsWithReport(
  candidates: RuleSuggestionCandidate[],
  patientNames: string[] = [],
): RuleSuggestionFilterReport {
  const seen = new Set<string>();
  const accepted: RuleSuggestionCandidate[] = [];
  const excluded: ExcludedRuleSuggestion[] = [];
  for (const item of candidates) {
    const rule = normalizeRuleText(item.rule);
    const unsafeReason = getUnsafeRuleReason(rule, patientNames);
    if (unsafeReason) {
      excluded.push({ kind: item.kind, rule, reason: unsafeReason });
      continue;
    }
    const dedupeKey = `${item.kind}::${rule.toLowerCase()}`;
    if (seen.has(dedupeKey)) {
      continue;
    }
    seen.add(dedupeKey);
    accepted.push({
      ...item,
      rule,
      rationale: normalizeRuleText(item.rationale || ''),
    });
  }
  return { accepted, excluded };
}

export function filterUnsafeRuleSuggestions(
  candidates: RuleSuggestionCandidate[],
  patientNames: string[] = [],
): RuleSuggestionCandidate[] {
  return filterRuleSuggestionsWithReport(candidates, patientNames).accepted;
}

export function extractDeterministicRuleSuggestions(
  beforeOpinion: string,
  afterOpinion: string,
): RuleSuggestionCandidate[] {
  const before = beforeOpinion.trim();
  const after = afterOpinion.trim();
  if (!after || before === after) return [];

  const candidates: RuleSuggestionCandidate[] = [];

  const endingRule = suggestEndingRuleFromDiff(before, after);
  if (endingRule) {
    candidates.push({
      id: stableCandidateId('det', 'style', endingRule, 0),
      kind: 'style',
      rule: endingRule,
      rationale: '수정한 문장 종결 표현을 반영합니다.',
      source: 'deterministic',
    });
  }

  const beforeMetrics = countOpinionMetrics(before);
  const afterMetrics = countOpinionMetrics(after);

  if (
    afterMetrics.sentences >= 1 &&
    afterMetrics.sentences <= 6 &&
    beforeMetrics.sentences > 0 &&
    afterMetrics.sentences !== beforeMetrics.sentences
  ) {
    const sentenceRule = `검토의견은 ${afterMetrics.sentences}문장으로 간결하게 작성합니다.`;
    candidates.push({
      id: stableCandidateId('det', 'style', sentenceRule, 1),
      kind: 'style',
      rule: sentenceRule,
      rationale: `문장 수가 ${beforeMetrics.sentences}문장에서 ${afterMetrics.sentences}문장으로 조정되었습니다.`,
      source: 'deterministic',
    });
  }

  if (beforeMetrics.chars >= 120 && afterMetrics.chars > 0 && afterMetrics.chars <= Math.floor(beforeMetrics.chars * 0.8)) {
    const roundedLimit = Math.max(100, Math.ceil(afterMetrics.chars / 50) * 50);
    if (roundedLimit <= 450) {
      const lengthRule = `검토의견 분량은 ${roundedLimit}자 이내로 유지합니다.`;
      candidates.push({
        id: stableCandidateId('det', 'style', lengthRule, 2),
        kind: 'style',
        rule: lengthRule,
        rationale: `전체 분량이 ${beforeMetrics.chars}자에서 ${afterMetrics.chars}자로 압축되었습니다.`,
        source: 'deterministic',
      });
    }
  }

  const beforeLines = before.split(/\r?\n/).filter((l) => l.trim().length > 0).length;
  const afterLines = after.split(/\r?\n/).filter((l) => l.trim().length > 0).length;
  if (beforeLines === 1 && afterLines >= 2) {
    const lineRule = '검토의견은 핵심 내용이나 날짜 흐름별로 줄바꿈해 구분합니다.';
    candidates.push({
      id: stableCandidateId('det', 'style', lineRule, 3),
      kind: 'style',
      rule: lineRule,
      rationale: '한 덩어리 문장을 여러 줄로 나누어 가독성을 높였습니다.',
      source: 'deterministic',
    });
  }

  const addedSegment = after;
  if (
    (/(동시\s*중단|동시\s*투여)/.test(addedSegment) && !/(동시\s*중단|동시\s*투여)/.test(before)) ||
    (/(병용\s*약물|병용\s*투약)/.test(addedSegment) && !/(동시\s*중단|동시\s*투여|병용\s*약물|병용\s*투약)/.test(before))
  ) {
    const concurrentRule =
      '두 약물을 동시에 중단하거나 투여한 경우, 어느 약물의 영향인지 구분할 수 있는지 근거와 한계를 함께 확인합니다.';
    candidates.push({
      id: stableCandidateId('det', 'criteria', concurrentRule, 4),
      kind: 'criteria',
      rule: concurrentRule,
      rationale: '병용/동시 중단 약물의 기여도 구분 확인 항목이 새로 추가되었습니다.',
      source: 'deterministic',
    });
  }

  if (
    /(호전\s*여부\s*미상|확인되지\s*않|중단\s*후\s*(?:경과|호전))/.test(addedSegment) &&
    !/(호전\s*여부\s*미상|확인되지\s*않|중단\s*후\s*(?:경과|호전))/.test(before)
  ) {
    const dechallengeRule =
      '약물 중단 후 증상 호전 여부가 명확히 기록되지 않았으면 호전 확인과 구분해 미상으로 명시합니다.';
    candidates.push({
      id: stableCandidateId('det', 'criteria', dechallengeRule, 5),
      kind: 'criteria',
      rule: dechallengeRule,
      rationale: '중단 후 호전 확인 vs 미상 구분 항목이 새로 반영되었습니다.',
      source: 'deterministic',
    });
  }

  if (
    /(재투여|재노출)/.test(addedSegment) &&
    !/(재투여|재노출)/.test(before)
  ) {
    const rechallengeRule =
      '재투여(재노출) 이력과 재발 여부가 의무기록에서 확인되는지 분리해 기재합니다.';
    candidates.push({
      id: stableCandidateId('det', 'criteria', rechallengeRule, 6),
      kind: 'criteria',
      rule: rechallengeRule,
      rationale: '재투여/재노출 확인 질문이 검토의견에 반영되었습니다.',
      source: 'deterministic',
    });
  }

  return filterUnsafeRuleSuggestions(candidates);
}

export function buildRuleSuggestionPrompt(params: {
  beforeOpinion: string;
  afterOpinion: string;
  drugNames?: string[];
}): { system: string; user: string } {
  const system = [
    '당신은 ADR Note의 임상 검토의견 편집 차이에서 일반화 가능한 규칙 후보만 추출하는 도우미입니다.',
    '규칙은 두 종류로만 분류합니다:',
    '1. "style": 문장 종결 어미, 문체(존댓말/평어), 문장 수, 분량 상한, 줄바꿈/구조 규칙.',
    '2. "criteria": 평가 시 확인해야 할 일반적인 임상 질문 또는 불확실성 설명 기준(예: 동시 중단 약물 구분, 중단 후 호전 미상 명시, 대체 원인 확인).',
    '절대 금지:',
    '- 특정 약물이나 증상에 특정 인과성 등급(Certain/Probable/Possible/Unlikely/확실함/상당함/가능함 등)을 고정하거나 항상 같은 등급으로 판정하라는 규칙을 만들지 마세요.',
    '- 환자 이름, 등록번호, 생년월일, 구체적 날짜(YYYY-MM-DD, O월 O일)를 규칙에 포함하지 마세요.',
    '응답은 반드시 아래 형식의 JSON 코드 블록 하나만 출력하세요:',
    '```adr-rule-suggestions',
    '{',
    '  "suggestions": [',
    '    { "kind": "style", "rule": "...", "rationale": "..." },',
    '    { "kind": "criteria", "rule": "...", "rationale": "..." }',
    '  ]',
    '}',
    '```',
  ].join('\n');

  const drugHint =
    params.drugNames && params.drugNames.length > 0
      ? `참고 약물 목록(규칙에는 일반화된 표현으로만 반영): ${params.drugNames.join(', ')}\n\n`
      : '';

  const user = [
    drugHint + '[수정 전 검토의견]',
    params.beforeOpinion.trim() || '(없음)',
    '',
    '[수정 후 검토의견]',
    params.afterOpinion.trim() || '(없음)',
    '',
    '위 수정 차이에서 다음 사례에도 재사용할 만한 규칙 후보를 빠짐없이 제안해 주세요.',
  ].join('\n');

  return { system, user };
}

export function buildLongTextRuleExtractionPrompt(params: {
  sourceText: string;
  existingCriteria?: string;
  existingStyleRules?: string[];
}): { system: string; user: string } {
  const system = [
    '당신은 ADR Note의 평가 방식 설정을 돕는 도우미입니다.',
    '입력된 긴 글(과거 검토의견 모음, 약물안전센터 기준, 작성 가이드라인 등)에서 다음 규칙 후보만 추출합니다.',
    '1. "criteria": 평가 기준 · 판정 원칙. 인과성 판정 시 확인할 일반 원칙과 불확실성 서술 기준.',
    '2. "style": 검토의견의 문체·구성 규칙. 문장 종결 어미, 존댓말/평어, 문장 수, 분량 상한, 줄바꿈/구성.',
    '3. "ending"(선택): 글이 일관되게 요구할 때만 "concise" 또는 "polite" 중 하나.',
    '안전 제약:',
    '- 특정 약물이나 증상에 특정 인과성 등급(Certain/Probable/Possible/Unlikely/확실함/상당함/가능함 등)을 고정하거나 항상 같은 등급으로 판정하라는 규칙을 만들지 마세요.',
    '- 환자 이름, 등록번호, 생년월일, 구체적 날짜(YYYY-MM-DD, O월 O일)를 규칙에 포함하지 마세요.',
    '- 원문에 없는 내용을 추정하지 말고, 원문에서 확인되는 원칙만 간결한 항목형 문장으로 쓰세요.',
    '- 이미 있는 기준·규칙과 중복되는 후보는 만들지 마세요.',
    '응답은 반드시 아래 형식의 JSON 코드 블록 하나만 출력하세요:',
    '```adr-rule-extraction',
    '{',
    '  "criteria": [',
    '    { "rule": "...", "rationale": "..." }',
    '  ],',
    '  "style": [',
    '    { "rule": "...", "rationale": "..." }',
    '  ],',
    '  "ending": "concise"',
    '}',
    '```',
  ].join('\n');

  const source = params.sourceText.trim();
  const existingCriteria = (params.existingCriteria || '').trim();
  const existingStyleRules = (params.existingStyleRules || [])
    .map((rule) => rule.trim())
    .filter(Boolean);

  const user = [
    '[이미 있는 평가 기준]',
    existingCriteria || '(없음)',
    '',
    '[이미 있는 표현 규칙]',
    existingStyleRules.length > 0 ? existingStyleRules.map((rule) => `- ${rule}`).join('\n') : '(없음)',
    '',
    '[긴 글 원문]',
    source || '(없음)',
    '',
    '위 글에서 재사용할 만한 criteria와 style 후보를 빠짐없이 추출해 주세요.',
  ].join('\n');

  return { system, user };
}

function extractSuggestionJsonText(rawReply: string): string | null {
  const taggedFence = rawReply.match(/```(?:adr-rule-suggestions|adr-rule-extraction|json)\s*([\s\S]*?)```/i);
  if (taggedFence?.[1]) return taggedFence[1].trim();

  const firstBrace = rawReply.indexOf('{');
  const lastBrace = rawReply.lastIndexOf('}');
  if (firstBrace >= 0 && lastBrace > firstBrace) {
    return rawReply.slice(firstBrace, lastBrace + 1);
  }
  return null;
}

export function parseRuleSuggestionsResponse(
  rawReply: string,
  patientNames: string[] = [],
): RuleSuggestionCandidate[] {
  const jsonText = extractSuggestionJsonText(rawReply);
  if (!jsonText) return [];

  let parsed: unknown;
  try {
    parsed = JSON.parse(jsonText);
  } catch {
    return [];
  }

  const list = Array.isArray(parsed)
    ? parsed
    : typeof parsed === 'object' && parsed !== null && Array.isArray((parsed as { suggestions?: unknown }).suggestions)
      ? (parsed as { suggestions: unknown[] }).suggestions
      : [];

  const rawCandidates: RuleSuggestionCandidate[] = [];
  list.forEach((entry, idx) => {
    if (!entry || typeof entry !== 'object') return;
    const rec = entry as Record<string, unknown>;
    const kind = rec.kind === 'criteria' ? 'criteria' : rec.kind === 'style' ? 'style' : null;
    const rule = typeof rec.rule === 'string' ? rec.rule.trim() : '';
    const rationale = typeof rec.rationale === 'string' ? rec.rationale.trim() : '';
    if (!kind || !rule) return;
    rawCandidates.push({
      id: stableCandidateId('ai', kind, rule, idx),
      kind,
      rule,
      rationale: rationale || (kind === 'criteria' ? 'AI가 추출한 평가 확인 질문 후보입니다.' : 'AI가 추출한 문체 규칙 후보입니다.'),
      source: 'ai',
    });
  });

  return filterUnsafeRuleSuggestions(rawCandidates, patientNames);
}

function collectLongTextEntries(
  value: unknown,
  kind: SuggestedRuleKind,
  rawCandidates: RuleSuggestionCandidate[],
): void {
  if (!Array.isArray(value)) return;
  value.forEach((entry, idx) => {
    if (typeof entry === 'string') {
      const rule = entry.trim();
      if (!rule) return;
      rawCandidates.push({
        id: stableCandidateId('longtext', kind, rule, idx),
        kind,
        rule,
        rationale: kind === 'criteria' ? '긴 글에서 추출한 판정 원칙 후보입니다.' : '긴 글에서 추출한 표현 규칙 후보입니다.',
        source: 'ai',
      });
      return;
    }
    if (!entry || typeof entry !== 'object') return;
    const rec = entry as Record<string, unknown>;
    const rule = typeof rec.rule === 'string' ? rec.rule.trim() : '';
    if (!rule) return;
    const rationale = typeof rec.rationale === 'string' ? rec.rationale.trim() : '';
    rawCandidates.push({
      id: stableCandidateId('longtext', kind, rule, idx),
      kind,
      rule,
      rationale: rationale || (kind === 'criteria' ? '긴 글에서 추출한 판정 원칙 후보입니다.' : '긴 글에서 추출한 표현 규칙 후보입니다.'),
      source: 'ai',
    });
  });
}

export function parseLongTextRuleExtractionResponse(
  rawReply: string,
  patientNames: string[] = [],
): LongTextRuleExtractionResult {
  const empty: LongTextRuleExtractionResult = { candidates: [], excludedCount: 0, excludedReasons: [] };
  const jsonText = extractSuggestionJsonText(rawReply);
  if (!jsonText) return empty;

  let parsed: unknown;
  try {
    parsed = JSON.parse(jsonText);
  } catch {
    return empty;
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return empty;

  const rec = parsed as Record<string, unknown>;
  const rawCandidates: RuleSuggestionCandidate[] = [];
  collectLongTextEntries(rec.criteria, 'criteria', rawCandidates);
  collectLongTextEntries(rec.style, 'style', rawCandidates);

  if (rawCandidates.length === 0 && Array.isArray(rec.suggestions)) {
    rec.suggestions.forEach((entry, idx) => {
      if (!entry || typeof entry !== 'object') return;
      const item = entry as Record<string, unknown>;
      const kind = item.kind === 'criteria' ? 'criteria' : item.kind === 'style' ? 'style' : null;
      const rule = typeof item.rule === 'string' ? item.rule.trim() : '';
      if (!kind || !rule) return;
      const rationale = typeof item.rationale === 'string' ? item.rationale.trim() : '';
      rawCandidates.push({
        id: stableCandidateId('longtext', kind, rule, idx),
        kind,
        rule,
        rationale,
        source: 'ai',
      });
    });
  }

  const report = filterRuleSuggestionsWithReport(rawCandidates, patientNames);
  const endingRaw = typeof rec.ending === 'string' ? rec.ending.trim().toLowerCase() : '';
  const ending: SuggestedEnding | undefined =
    endingRaw === 'concise' || endingRaw === 'polite' ? endingRaw : undefined;

  return {
    candidates: report.accepted,
    excludedCount: report.excluded.length,
    excludedReasons: Array.from(new Set(report.excluded.map((item) => item.reason))),
    ...(ending ? { ending } : {}),
  };
}
