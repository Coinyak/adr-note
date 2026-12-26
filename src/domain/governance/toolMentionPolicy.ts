import type { CompiledRuleSet } from '../../types/governance';

export type EvalToolKey = 'who' | 'kor' | 'naranjo' | 'ctcae';
export type ToolMentionIntent = 'mention' | 'suppress';
export type ToolMentionDirectives = Partial<Record<EvalToolKey | 'all', ToolMentionIntent>>;
export type ResolvedToolMentionPolicy = Record<EvalToolKey, ToolMentionIntent | 'default'>;

const TOOL_KEYS: readonly EvalToolKey[] = ['who', 'kor', 'naranjo', 'ctcae'];
const TOOL_PATTERNS: ReadonlyArray<readonly [EvalToolKey, RegExp]> = [
  ['who', /\bWHO[-\s]?UMC\b/i],
  ['kor', /한국형(?:\s*v?2\.0)?/i],
  ['naranjo', /\bNaranjo\b|나란조/i],
  ['ctcae', /\bCTCAE\b/i],
];
const ALL_TOOLS_RE = /(?:(?:평가|판정)\s*도구|도구\s*(?:명칭|이름|약어)|판정\s*도구\s*약어|약어)/;
const NAMING_REF_TOKEN_RE =
  /(?<![가-힣A-Za-z0-9])(?:명칭|이름|단어|표기|약어)(?=$|[^가-힣]|(?:은|는|이|가|을|를|만|도|의|으로|로|에|에서|이나|나)(?![가-힣]))/g;
const ANAPHORIC_PREFIX_RE =
  /(?:^|[\s,(])(?:그|해당|동|위|이|단|다만|절대|직접|별도로|가능하면|항상|반드시)$|(?:에서|에서는|에는|에|만|도|으로|로|부터|까지)$|[,:(]$/;
const CLAUSE_SPLIT_RE = /[.;\n]+|,|\s+(?:그리고|반면)\s+|(?:하되|이되|지만|으나|는데|하고|하며|이고|이며)(?=\s|$)/;
const DOUBLE_NEGATION_KEEP_RE = /(?:빼|제외|생략|삭제|숨기|숨겨|지우)(?:하)?지\s*(?:말|마|않)/;
const SUPPRESS_VERB_RE =
  /(?:쓰|적|언급하|표시하|노출하|표기하|사용하)지\s*(?:말|마|않)|제외|생략|삭제|숨기|숨겨|지우|빼(?:줘|주|고|며|어|라|요|야|세요)?(?![가-힣])|(?:없이|금지|말라|마라)(?![가-힣])/;
const MENTION_VERB_RE = /(?:반드시\s*)?(?:유지|표기|명시|포함|사용|기재|표시|언급)/;

const TOOL_LABELS: Record<EvalToolKey, string> = {
  who: 'WHO-UMC',
  kor: '한국형',
  naranjo: 'Naranjo',
  ctcae: 'CTCAE',
};

function detectToolsInClause(clause: string): Array<EvalToolKey | 'all'> {
  const found: Array<EvalToolKey | 'all'> = [];
  for (const [key, pattern] of TOOL_PATTERNS) {
    if (pattern.test(clause)) found.push(key);
  }
  if (found.length === 0 && ALL_TOOLS_RE.test(clause)) found.push('all');
  return found;
}

function detectIntentInClause(clause: string): ToolMentionIntent | null {
  if (DOUBLE_NEGATION_KEEP_RE.test(clause)) return 'mention';
  if (SUPPRESS_VERB_RE.test(clause)) return 'suppress';
  if (MENTION_VERB_RE.test(clause)) return 'mention';
  return null;
}

function hasAnaphoricNamingRef(clause: string): boolean {
  for (const match of clause.matchAll(NAMING_REF_TOKEN_RE)) {
    const before = clause.slice(0, match.index ?? 0).trim();
    if (!before || ANAPHORIC_PREFIX_RE.test(before)) return true;
  }
  return false;
}

/**
 * 단일 규칙 문장에서 평가 도구별 표기(mention)·생략(suppress) 의도를 독립적으로 추출한다.
 * 여러 규칙을 문자열로 합쳐 판단하지 않으므로 다른 규칙의 단어('마지막'의 '마' 등)가 섞이지 않는다.
 */
export function parseToolMentionDirectives(ruleText: string): ToolMentionDirectives {
  const out: ToolMentionDirectives = {};
  const clauses = ruleText.normalize('NFKC').split(CLAUSE_SPLIT_RE).map((c) => c.trim()).filter(Boolean);
  let lastSubjects: Array<EvalToolKey | 'all'> = [];
  for (const clause of clauses) {
    const explicit = detectToolsInClause(clause);
    const subjects = explicit.length > 0
      ? explicit
      : hasAnaphoricNamingRef(clause) ? lastSubjects : [];
    if (explicit.length > 0) lastSubjects = explicit;
    if (subjects.length === 0) continue;
    const intent = detectIntentInClause(clause);
    if (!intent) continue;
    for (const target of subjects) out[target] = intent;
  }
  return out;
}

/** 같은 규칙 집합에서 추출한 toolMention 방향을 단일 슬롯 값으로 요약한다. */
export function summarizeToolMentionSlotValue(texts: readonly string[]): string {
  const merged: ToolMentionDirectives = {};
  for (const text of texts) {
    for (const [key, intent] of Object.entries(parseToolMentionDirectives(text)) as Array<[EvalToolKey | 'all', ToolMentionIntent]>) {
      if (!merged[key]) merged[key] = intent;
    }
  }
  const suppressed = TOOL_KEYS.filter((k) => merged[k] === 'suppress' || (merged[k] === undefined && merged.all === 'suppress'));
  const mentioned = TOOL_KEYS.filter((k) => merged[k] === 'mention' || (merged[k] === undefined && merged.all === 'mention'));
  const parts: string[] = [];
  if (suppressed.length > 0) parts.push(`${suppressed.map((k) => TOOL_LABELS[k]).join('·')} 명칭·약어는 검토의견에서 생략한다`);
  if (mentioned.length > 0) parts.push(`${mentioned.map((k) => TOOL_LABELS[k]).join('·')} 명칭은 필요한 곳에 표기한다`);
  if (parts.length === 0) return '판정 도구 표기는 사용자 지정 규칙을 따른다. JSON의 causality.who 형식은 유지한다.';
  return `${parts.join(', ')}. JSON의 causality.who 형식은 유지한다.`;
}

/** 두 규칙의 toolMention 방향이 동일한 대상 도구에서 정면 충돌하는지 판정한다. */
export function hasToolMentionConflict(a: ToolMentionDirectives, b: ToolMentionDirectives): boolean {
  const resolve = (d: ToolMentionDirectives, k: EvalToolKey): ToolMentionIntent | undefined => d[k] ?? d.all;
  return TOOL_KEYS.some((k) => {
    const left = resolve(a, k);
    const right = resolve(b, k);
    return Boolean(left && right && left !== right);
  });
}

/** 우선순위가 높은 활성 규칙부터 도구별 최종 표기 정책을 결정한다. */
export function resolveToolMentionPolicy(
  compiled: Pick<CompiledRuleSet, 'applied'>,
): ResolvedToolMentionPolicy {
  const policy: ResolvedToolMentionPolicy = {
    who: 'default',
    kor: 'default',
    naranjo: 'default',
    ctcae: 'default',
  };
  for (const rule of compiled.applied) {
    if (rule.scope === 'tier1_safety' || rule.scope === 'tier1_guideline') continue;
    const directives = parseToolMentionDirectives(rule.text);
    for (const key of TOOL_KEYS) {
      if (policy[key] !== 'default') continue;
      if (directives[key]) policy[key] = directives[key]!;
    }
    if (directives.all) {
      for (const key of TOOL_KEYS) {
        if (policy[key] === 'default') policy[key] = directives.all;
      }
    }
  }
  return policy;
}

const KO_PARTICLE_TAIL = '(?:으로|로|에\\s*따라|에서|은|는|이|가)(?![가-힣])';
const toolSuffix = (nouns: string) =>
  `(?:\\s*(?:${nouns})(?:${KO_PARTICLE_TAIL}|(?![가-힣]))|${KO_PARTICLE_TAIL})?`;

const WHO_MENTION_RE = new RegExp(
  `\\bWHO[-\\s]?UMC${toolSuffix('기준상?|등급상?|판정상?|평가상?')}(?:\\s*라는\\s*단어(?:는|은|를)?(?![가-힣])|\\s*[:：])?\\s*`,
  'gi',
);
const NARANJO_MENTION_RE = new RegExp(
  `(?:\\bNaranjo\\b|나란조)${toolSuffix('척도상?|알고리즘상?|기준상?|점수상?')}(?:\\s*[:：])?\\s*`,
  'gi',
);
const KOR_MENTION_RE = new RegExp(
  `한국형(?:\\s*v?2\\.0)?${toolSuffix('체크리스트|척도상?|기준상?|점수상?')}(?:\\s*[:：])?\\s*`,
  'gi',
);
const CTCAE_MENTION_RE = new RegExp(
  `(?:\\bNCI\\s+)?\\bCTCAE(?:\\s*v?\\d+(?:\\.\\d+)?)?${toolSuffix('기준상?|등급상?')}(?:\\s*[:：])?\\s*`,
  'gi',
);

/**
 * V5 교차검증과 수리가 끝난 최종 검토의견에서 사용자가 명시적으로 생략을 지정한 평가 도구 명칭만 안전하게 제거한다.
 * 등급(Probable/Possible/상당히 확실함), 수치, 날짜, 약물명, 부정어, 구조화 causality.who는 변경하지 않는다.
 */
export function applyDeterministicOpinionToolRules(
  opinion: string,
  compiled: Pick<CompiledRuleSet, 'applied'>,
): string {
  if (!opinion) return opinion;
  const policy = resolveToolMentionPolicy(compiled);
  let out = opinion;
  if (policy.who === 'suppress') {
    out = out
      .replace(/\(\s*WHO[-\s]?UMC(?:\s*기준)?\s*\)/gi, '')
      .replace(WHO_MENTION_RE, '');
  }
  if (policy.naranjo === 'suppress') {
    out = out
      .replace(/\(\s*(?:Naranjo|나란조)(?:\s*척도)?\s*\)/gi, '')
      .replace(NARANJO_MENTION_RE, '');
  }
  if (policy.kor === 'suppress') {
    out = out
      .replace(/\(\s*한국형(?:\s*v?2\.0)?\s*\)/gi, '')
      .replace(KOR_MENTION_RE, '');
  }
  if (policy.ctcae === 'suppress') {
    out = out
      .replace(/\(\s*(?:NCI\s+)?CTCAE(?:\s*v?\d+(?:\.\d+)?)?\s*\)/gi, '')
      .replace(CTCAE_MENTION_RE, '');
  }
  if (out === opinion) return opinion;
  return out
    .replace(/\(\s*\)/g, '')
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/[ \t]+([.,;!?])/g, '$1')
    .replace(/([(\[])\s+/g, '$1')
    .trim();
}
