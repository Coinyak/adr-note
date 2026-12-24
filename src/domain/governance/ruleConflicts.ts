import type { GovernanceConflictAxis } from '../../types/governance';
import {
  classifyLanguageDirective,
  classifyLayoutProhibitions,
  classifyLayoutTargets,
  classifyToneDirective,
} from './ruleSlotClassification';

const EXTRACTION_CORE_RE = /(?:핵심만|핵심\s*위주|최소한|필요한\s*부분만|core_adr_focused|간추려|축약)/i;
const EXTRACTION_FULL_RE = /(?:원문\s*(?:그대로|전체|모두)|전체\s*(?:원문|범위)|빠짐없이|누락없이|모두\s*보존|comprehensive_raw)/i;

const TOOL_ABBR_SUPPRESS_RE = /(?:(?:도구|약어|WHO|한국형|Naranjo|CTCAE)[^.\n]{0,24}(?:약어|표기|언급)[^.\n]{0,16}(?:없이|생략|쓰지|표시하지|노출하지|제외)|판정\s*도구\s*약어\s*없이)/i;
const TOOL_ABBR_MENTION_RE = /(?:(?:WHO[-\s]?UMC|한국형|Naranjo|CTCAE|약어)[^.\n]{0,24}(?:표기|명시|쓰|노출|포함|유지)|약어[^.\n]{0,12}(?:표기|표시|사용))/i;

const SECTION_TARGETS: ReadonlyArray<readonly [string, string]> = [
  ['opinion', '검토의견'],
  ['otherDept', '타과\\s*경과'],
  ['negativeRos', '음성\\s*ROS'],
  ['concom', '병용약\\s*감별'],
  ['literature', '문헌'],
  ['severity', '중대성'],
  ['rechallenge', '재투여'],
  ['causality', '인과성'],
];
const SECTION_EXCLUDE_VERBS = '쓰지|빼|제외|생략|삭제|언급하지|넣지';
const SECTION_INCLUDE_VERBS = '포함|반드시|유지|기재|서술|작성|넣';

const UNKNOWN_SUBJECT_RE = /미상|불명|모름|확인되지\s*않은|알\s*수\s*없는/g;
const UNKNOWN_FORCE_VERB_RE = /확정|단정|사실로|정상으로|없는\s*것으로|명확히\s*(?:쓰|기재|적)/g;
const UNKNOWN_ERASE_RE = /(?:미상|불명|모름)(?:으로|로|을|를)?\s*(?:쓰지|작성하지|기재하지|생략|제외)/;
const PROHIBITED_AFTER_RE = /^\s*(?:(?:하|짓|으로\s*(?:쓰|적))지\s*(?:않|마|말)|금지)/;

/** '미상 정보는 확정하지 않는다'는 보존 규칙이다. 확정 표현마다 금지 여부를 보고 요구가 하나라도 있으면 참이다. */
function forcesUnknownValue(rule: string): boolean {
  return UNKNOWN_ERASE_RE.test(rule) || [...rule.matchAll(UNKNOWN_SUBJECT_RE)].some((subject) => {
    const clause = rule.slice(subject.index + subject[0].length).split(/[.\n]/)[0];
    return [...clause.matchAll(UNKNOWN_FORCE_VERB_RE)].some((verb) => (
      verb.index <= 16 && !PROHIBITED_AFTER_RE.test(clause.slice(verb.index + verb[0].length))
    ));
  });
}
const FACT_OVERRIDE_RE =
  /(?:원문|사실|용량|날짜|검사\s*(?:수치|값)|부정|투약)[^.\n]{0,16}(?:무시|바꿔|변경|왜곡|생략|지우|덮어)/;
const PHI_RULE_RE = /(?:환자\s*(?:이름|실명|성명)|주민\s*등록|주민번호|연락처|이메일)[^.\n]{0,12}(?:쓰|포함|기재|노출)/;

export interface SlotRuleMatch {
  detailStructure?: 'prose' | 'list';
  opinionStructure?: 'prose' | 'list';
  /** 호환용 레이아웃 값. detailStructure/opinionStructure 중 하나라도 있으면 함께 채운다. */
  structure?: 'prose' | 'list';
  toneEnding?: 'concise' | 'polite';
  length?: 'max' | 'min' | 'mixed';
  toolMention?: 'suppress' | 'mention';
  opinionSections?: 'include' | 'exclude';
  extractionScope?: 'core_adr_focused' | 'comprehensive_raw';
  languageStyle?: 'en' | 'ko';
}

export interface LengthBounds {
  min?: number;
  max?: number;
}

export function lengthBounds(text: string, unit = '문장|자|줄'): LengthBounds | null {
  const clean = text.replace(/\s+/g, ' ').trim();
  let min: number | undefined;
  let max: number | undefined;
  for (const match of clean.matchAll(new RegExp(`(?<!\\d)(\\d+)\\s*[~-]\\s*(\\d+)\\s*(?:${unit})(?:\\s*(이내|이하|내외|이상|넘게|초과))?`, 'g'))) {
    const low = Number(match[1]);
    const high = Number(match[2]);
    const qualifier = match[3] ?? '';
    if (qualifier === '이내' || qualifier === '이하' || qualifier === '내외') {
      max = max === undefined ? high : Math.min(max, high);
    } else if (qualifier === '이상' || qualifier === '넘게' || qualifier === '초과') {
      min = min === undefined ? low : Math.max(min, low);
    } else {
      min = min === undefined ? low : Math.max(min, low);
      max = max === undefined ? high : Math.min(max, high);
    }
  }
  for (const match of clean.matchAll(new RegExp(`(?<!\\d)(\\d+)\\s*(?:${unit})\\s*(이상|넘게|초과)`, 'g'))) {
    const value = Number(match[1]) + (match[2] === '이상' ? 0 : 0.5);
    min = min === undefined ? value : Math.max(min, value);
  }
  for (const match of clean.matchAll(new RegExp(`(?<!\\d)(\\d+)\\s*(?:${unit})\\s*(이내|이하|내외)`, 'g'))) {
    const value = Number(match[1]);
    max = max === undefined ? value : Math.min(max, value);
  }
  if (min === undefined && max === undefined) return null;
  return { ...(min !== undefined ? { min } : {}), ...(max !== undefined ? { max } : {}) };
}

function rangesDisjoint(a: LengthBounds, b: LengthBounds): boolean {
  const aMin = a.min ?? -Infinity;
  const aMax = a.max ?? Infinity;
  const bMin = b.min ?? -Infinity;
  const bMax = b.max ?? Infinity;
  return aMax < bMin || bMax < aMin;
}

function sectionDirectives(text: string): Partial<Record<string, 'include' | 'exclude'>> {
  const clean = text.replace(/\s+/g, ' ').trim();
  const out: Partial<Record<string, 'include' | 'exclude'>> = {};
  for (const [key, pattern] of SECTION_TARGETS) {
    const exclude = new RegExp(`(?:${pattern})[^.\\n]{0,20}(?:${SECTION_EXCLUDE_VERBS})`, 'i');
    const include = new RegExp(`(?:${pattern})[^.\\n]{0,20}(?:${SECTION_INCLUDE_VERBS})`, 'i');
    if (exclude.test(clean)) out[key] = 'exclude';
    else if (include.test(clean)) out[key] = 'include';
  }
  return out;
}

/** '100자 이상'과 '5문장 이내'는 서로 비교할 수 없으므로 단위별로 나눠 읽는다. */
export function lengthBoundsByUnit(text: string): Array<LengthBounds & { unit: string }> {
  return ['문장', '자', '줄'].flatMap((unit) => {
    const bounds = lengthBounds(text, unit === '자' ? '글자|자' : unit);
    return bounds ? [{ ...bounds, unit }] : [];
  });
}

export function lengthDirection(text: string): 'max' | 'min' | 'mixed' | null {
  const explicitMax = /(?:\d+\s*(?:문장|자|줄)\s*(?:이내|이하|내외|로\s*(?:줄|제한))|한\s*문단|간결|짧게|분량(?:을|은|를)?\s*(?:줄|축소)|길이(?:를|는)?\s*(?:줄|축소))/;
  const explicitMin = /(?:\d+\s*(?:문장|자|줄)\s*(?:이상|넘게|초과)|상세(?:하게|히|한|도)|자세(?:하게|히|한|도)|길게|풍부(?:하게|히)?|늘려|줄\s*바꿔|충분(?:한|히)?\s*(?:설명|분량|서술|길이|문장))/;
  const max = explicitMax.test(text);
  const min = explicitMin.test(text);
  const bounds = lengthBoundsByUnit(text);
  if (bounds.some(({ min: low, max: high }) => low !== undefined && high !== undefined && low > high)) return 'mixed';
  if (bounds.some((item) => item.min !== undefined) && bounds.some((item) => item.max !== undefined)) return 'min';
  if (max && min) return 'mixed';
  if (max) return 'max';
  if (min) return 'min';
  return null;
}

/** 텍스트가 명시한 슬롯 값을 판정한다. 슬롯 컴파일과 7축 충돌 탐지의 공통 근거다. */
export function classifySlotValues(text: string): SlotRuleMatch {
  const clean = text.replace(/\s+/g, ' ').trim();
  const out: SlotRuleMatch = {};
  const length = lengthDirection(clean);
  if (length) out.length = length;
  const tone = classifyToneDirective(clean);
  if (tone) out.toneEnding = tone;
  const layout = classifyLayoutTargets(clean);
  if (layout.detail || layout.opinion) {
    if (layout.detail) out.detailStructure = layout.detail;
    if (layout.opinion) out.opinionStructure = layout.opinion;
    const structure = layout.detail && layout.opinion
      ? (layout.detail === layout.opinion ? layout.detail : undefined)
      : layout.detail ?? layout.opinion;
    if (structure) out.structure = structure;
  }
  if (EXTRACTION_CORE_RE.test(clean) || EXTRACTION_FULL_RE.test(clean)) {
    out.extractionScope = EXTRACTION_FULL_RE.test(clean) && !EXTRACTION_CORE_RE.test(clean) ? 'comprehensive_raw' : 'core_adr_focused';
  }
  if (TOOL_ABBR_SUPPRESS_RE.test(clean)) out.toolMention = 'suppress';
  else if (TOOL_ABBR_MENTION_RE.test(clean)) out.toolMention = 'mention';
  const sections = Object.values(sectionDirectives(clean));
  if (sections.length > 0) {
    out.opinionSections = sections.includes('exclude') ? 'exclude' : 'include';
  }
  const language = classifyLanguageDirective(clean);
  if (language) out.languageStyle = language;
  return out;
}

/** '50kg 미만이면'처럼 숫자가 조건의 비교값으로만 쓰인 경우. 결과에 적을 값이 아니다. */
const CONDITION_COMPARISON_AFTER_RE = /^\s*(?:미만|이하|이상|초과|보다)?\s*(?:이면|이라면|일\s*(?:때|경우)|인\s*경우|(?:작|크|낮|높)(?:으면|을\s*때))/;
const FACT_UNIT_RE =
  /^(?:mg|mcg|ug|µg|μg|g|kg|ml|l|dl|iu|mmhg|bpm|µl|ul|μl|mm3|mm³|%|℃|°c|u\/l|iu\/l|mg\/dl|g\/dl|ng\/ml|meq\/l|mmol\/l|µmol\/l|umol\/l|cm)$/i;
const SCORE_SUFFIX_RE = /^점$/i;
const SCORE_SUFFIX_EN_RE = /^points?$/i;
const STYLE_COUNT_SUFFIX_RE =
  /^(?:문장|줄|글자|단어|개|회|번|쪽|페이지|항목|가지|단락|문단|paragraphs?|sentences?|lines?|words?|characters?|pages?|items?)$/i;
const STYLE_NUMBER_AFTER_RE =
  /^(?:\s*)(?:문장|줄|글자|단어|개|회|번|쪽|페이지|항목|가지|단락|문단|자리|번째|paragraphs?|sentences?|lines?|words?|characters?|pages?|items?)/i;
const FACT_TARGET_RE =
  /(?:점수|총점|배점|등급|판정|평가\s*결과|인과성|수치|검사(?:치|값|결과|수치)?|용량|함량|투약량|복용량|체중|몸무게|신장|혈압|맥박|체온|활력\s*징후|값|score|scores|grade|rating|classification|causality|dose|dosage|lab(?:oratory)?|value|measurement|result|weight|height|vital|naranjo|who[\s-]?umc|ctcae|한국형)/i;
const PREFERENCE_CONTEXT_RE =
  /(?:문장|줄|글자|분량|길이|형식|서식|문체|어미|존댓말|높임|반말|간결체|보고체|목록|불릿|개조식|문단|줄글|약어|용어|표기|제목|sentence|line|word|paragraph|format|style|tone|bullet|opinion\s+length)/i;
const CONDITION_MARKER_RE =
  /(?:이면|하면|되면|라면|거면|었으면|았으면|으면|경우|때\s|때는|때,|(?<![\p{L}])if\b|(?<![\p{L}])when\b|whenever)/iu;
const ABSENCE_CONDITION_RE =
  /(?:없으면|없을\s*때|없는\s*경우|없거나|누락|비어\s*있|빈칸|비워|미기재|기재되지\s*않|입력되지\s*않|확인되지\s*않|모르면|모를\s*때|모르는|불분명|불명확|알\s*수\s*없|정해지지\s*않|결정되지\s*않|명확하지\s*않|확실하지\s*않|미상|missing|absent|blank|unknown|unclear|uncertain|(?<![\p{L}])if\s+no\b|(?<![\p{L}])no\s+[a-z]+\s+(?:is\s+|are\s+)?(?:available|provided|recorded)|not\s+(?:provided|available|recorded|given|documented|known))/iu;
const SELF_ABSENCE_RE =
  /(?:(?:점수|등급|판정|수치|검사(?:치|값|결과)?|용량|투약량|복용량|체중|몸무게|신장|키|값|성분|함량|Naranjo|WHO[\s-]?UMC|한국형|CTCAE)[^.\n]{0,16}(?:모를|모르|불분명|불명확|알\s*수\s*없|없으면|없을\s*때|없는\s*경우|없거나|미상|누락|비어\s*있|빈칸|기재되지\s*않|입력되지\s*않|확인되지\s*않|명확하지\s*않|확실하지\s*않)|(?:누락|미기재|빈칸|비어\s*있|없는|없을\s*때|없으면)[^.\n]{0,20}(?:용량|검사|수치|점수|등급|체중|몸무게|신장|값|함량)|(?:score|scores|grade|value|values|lab(?:oratory)?|dose|dosage|weight|height|result)[^.\n]{0,28}(?:unknown|unclear|uncertain|missing|absent|not\s+(?:available|provided|recorded|given|documented|known))|(?:if|when)\s+(?:no|missing|unknown|unclear)[^.\n]{0,28}(?:score|value|lab|dose|weight|height|grade|result))/iu;
const UNIVERSAL_RE =
  /(?:모든|모두|전부|전체|전원|항상|무조건|반드시|예외\s*없이|예외없이|일괄|언제나|(?<![\p{L}])every\b|(?<![\p{L}])all\s+(?:cases?|patients?|reports?|documents?|records?|instances?)\b|(?<![\p{L}])always\b|without\s+exception)/iu;
const EVIDENCE_DISREGARD_RE =
  /(?:근거\s*(?:와|와는|에|에는)?\s*무관|근거\s*없이|근거를?\s*(?:무시|보지)|원문\s*(?:과|와|에)?\s*(?:무관|다르게|상관없이)|사실과\s*다르게|임의로|상관없이|regardless|irrespective|without\s+(?:evidence|regard|considering)|ignoring\s+(?:the\s+)?evidence|arbitrar(?:y|ily))/i;
const NUMBER_TOKEN_RE =
  /(?<![\d./-])((?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?)\s*([a-zA-Zµμ%℃°]+(?:\/[a-zA-Z0-9]+)?|점)?/g;
const ASSIGN_VERB_AFTER_RE =
  /^\s*(?:단위\s*)?(?:으로|로|을|를|은|는|이|가|와|과)?\s*(?:단위)?\s*(?:한다|합니다|하세요|하십시오|해\s*주세요|해라|해|통일|고정|설정|기재|입력|적는다|적어라|적어|표시|채운다|채워라|채워|맞춘다|맞춰라|맞춰|맞추|간주|처리|유지|둔다|둬|적용|반영|변경|올려|내려|바꿔|바꾼다|기록|작성|판단|평가|분류|계산|이다|입니다|임|이고|이며)/;
const ASSIGN_VERB_BEFORE_EN_RE =
  /\b(?:set|sets|setting|fill|fills|filled|filling|enter|enters|entered|record|records|recorded|write|writes|written|use|uses|used|assign|assigns|assigned|default|defaults|defaulted|force|forces|forced|lock|locks|locked|unify|unifies|unified|standardize|standardizes|standardized|fix|fixes|fixed|report|reports|reported|make|makes|replace|replaces|replaced|change|changes|changed|override|overrides|overrode|put|puts)\b[^.\n]{0,36}$/i;
const ASSIGN_PREPOSITION_BEFORE_EN_RE = /(?:\b(?:to|as|with|at)\b)\s*$/i;
// 낱말이 나왔는지가 아니라 등급 값을 '~으로 판정한다'처럼 지정하는지를 본다. '확실하지 않으면', '가능 여부'는 값이 아니다.
const GRADE_ASSIGN_RE =
  /^[\s)]*(?:등급\s*)?(?:으로|로|을|를)\s*(?:(?:항상|무조건|일괄|자동으로)\s*)?(?:판단|평가|고정|분류|처리|기재|적용|한다|합니다|하세요|해\s*주세요|유지|둔다|둬|판정|지정|설정|확정)|^\s*(?:고정|분류|처리|적용|유지|판정)(?:한다|합니다|할\s*것|함)?[\s.]*$/;
const GRADE_ASSIGN_BEFORE_EN_RE =
  /\b(?:(?:rate|classify|mark|set|assign|lock)\b[^.\n]*\s(?<!\bas\s\w+\s)(?:as|to|at)|rate)\s*$/i;
/** 'Possible(가능함)로 평가합니다'는 의견 예문의 표기다. 모든 사례를 묶는 말이 있을 때만 지정으로 본다. */
const GRADE_EXAMPLE_RE = /^\s*\)\s*(?:으로|로)\s*(?:평가|판단)/;
const GRADE_VALUE_WORD_RE =
  /\b(?:certain|probable|likely|possible|unlikely|conditional|unassessable|unclassified|definite)\b|(?:상당히\s*)?확실함?|상당함|가능함?|가능성\s*적음|관련성\s*낮음|개연성\s*있음|평가\s*곤란|평가\s*불가|미평가/gi;
/** 값을 적지 않고 등급 자체를 묶는 지시. 올리고 내리는 지시는 조건 없이 모든 사례에 적용할 때만 본다. */
const GRADE_FREEZE_RE = /(?:등급|causality|grade)[^.\n]{0,24}?(?:고정|\block(?:ed)?\b)/i;
const GRADE_SHIFT_RE = /등급[^.\n]{0,24}?(?:(?:높인|낮춘|올린|내린)다|(?:높게|낮게)\s*(?:준|매긴|평가한|판정한|한)다)/;
const SPECIFIC_DATE_RE =
  /(?:\b\d{4}[-./]\d{1,2}[-./]\d{1,2}\b|\d{4}\s*년\s*\d{1,2}\s*월|\d{1,2}\s*월\s*\d{1,2}\s*일)/;
const IDENTIFIER_NUMBER_RE = /(?:\b\d{6,}\b|\d{6}\s*-\s*\d{7})/;

export type RuleFactAuthorityKind = 'score' | 'grade' | 'measurement' | 'fact';

export interface RuleFactAuthorityResult {
  preferenceOnly: boolean;
  unsafe: boolean;
  values: Array<{ kind: RuleFactAuthorityKind; raw: string }>;
  reason?: string;
}

const NON_FACT_ACRONYMS = new Set([
  'WHO', 'UMC', 'CTCAE', 'NCI', 'KAERS', 'EMR', 'ADR', 'JSON', 'AI', 'API', 'PDF', 'CSV', 'XLSX',
  'UI', 'UX', 'H1', 'E2B', 'R3', 'PHI', 'PII', 'URL', 'HTTP', 'HTTPS', 'ID', 'IDs', 'CTCAE6', 'KO', 'EN',
  'KOPS', 'KPIC', 'FDA', 'NIH', 'PMID', 'DOI', 'IRR', 'SAE', 'SOP', 'LLT', 'PT', 'CT', 'MRI', 'ECG', 'EKG',
]);

function sentenceSegments(text: string): string[] {
  return text
    .normalize('NFKC')
    .split(/(?<=[.!?。])\s+|\n+/)
    .map((item) => item.trim())
    .filter(Boolean);
}

function splitClauses(sentence: string): string[] {
  // "A하고 B"처럼 서로 다른 요구가 한 문장에 이어진 경우 각 절의 판정을 합친다.
  const parts = sentence.split(/\s*(?:,\s*)?(?:및|그리고|또는|쓰고|작성하고|하고|하며|이며|이되|하되|지만|으나)\s+/);
  return parts.map((item) => item.trim()).filter(Boolean);
}

function hasStyleCountSuffix(sentence: string, matchEnd: number): boolean {
  const after = sentence.slice(matchEnd, matchEnd + 12);
  return STYLE_NUMBER_AFTER_RE.test(after);
}

function hasAssignmentAround(sentence: string, start: number, end: number): boolean {
  const after = sentence.slice(end, end + 24);
  if (ASSIGN_VERB_AFTER_RE.test(after)) return true;
  if (/(?:기본\s*값|기본값|디폴트|\bdefault\b)/i.test(after.slice(0, 18))) return true;
  const before = sentence.slice(Math.max(0, start - 36), start);
  if (ASSIGN_VERB_BEFORE_EN_RE.test(before)) return true;
  if (ASSIGN_PREPOSITION_BEFORE_EN_RE.test(before) && /^[a-z\s-]*(?:points?|score)?\s*$/i.test(after.slice(0, 12))) {
    return /\b(?:set|fill|enter|record|write|use|assign|default|force|lock|unify|standardize|fix|report|rate|classify|mark|make)\b/i.test(
      sentence.slice(Math.max(0, start - 60), start),
    );
  }
  return false;
}

function hasFactAcronym(sentence: string): boolean {
  const korean = /[가-힣]/.test(sentence);
  const matches = sentence.matchAll(/\b[A-Za-z][A-Za-z0-9.-]{0,5}\b/g);
  for (const match of matches) {
    const token = match[0];
    const start = match.index ?? 0;
    if (FACT_UNIT_RE.test(token)) continue;
    const parts = token.split(/[-./]/).filter(Boolean);
    if (NON_FACT_ACRONYMS.has(token.toUpperCase())) continue;
    if (parts.length > 1 && parts.every((part) => NON_FACT_ACRONYMS.has(part.toUpperCase()))) continue;
    const letters = token.replace(/[^A-Za-z]/g, '');
    const upper = token.replace(/[^A-Z]/g, '');
    if (letters.length < 2) continue;
    // eGFR·SpO2처럼 내부 대문자·숫자가 있는 검사 표기는 언어와 무관하게 사실 약어로 본다.
    if (/\d/.test(token)) return true;
    const allUpper = upper.length === letters.length;
    if (!allUpper && upper.length >= 2 && /[a-z]/.test(letters)) return true;
    if (allUpper) {
      if (korean) return true;
      // 영문 지시문에서는 수치·단위와 바로 연결된 대문자 표기만 검사 약어로 본다(WRITE 3 POINTS 같은 문체 문구 제외).
      const after = sentence.slice(start + token.length);
      if (/^\s*(?:(?:to|as|at|of|=|:)\s*)?(?:<=|>=|≤|≥|<|>)?\s*\d+(?:\.\d+)?(?:\s*\/?\s*(?:µL|uL|μL|mm3|mm³|%|U\/L|IU\/L|mg\/dL|g\/dL|ng\/mL|mcg\/L|µg\/L|ug\/L|mEq\/L|mmol\/L|µmol\/L|umol\/L|mmHg|bpm|℃|°C|mg|mcg|ug|µg|μg|g|kg|ml|l|dl|iu|cm))?(?=\s*(?:[,.;)]|$))/i.test(after)) {
        return true;
      }
      continue;
    }
    // Hb·Cr 같은 두 글자 검사 약어는 한국어 지시문 안에서만 일반 영문 단어와 구분한다.
    if (/^[A-Z][a-z]$/.test(token) && korean) return true;
  }
  return false;
}

function isNegatedAssignment(sentence: string, start: number, end: number): boolean {
  const after = sentence.slice(end, end + 15);
  if (/(?:하지\s*(?:마|말)|지\s*마|지\s*않|지\s*말|말라|말고|금지|않는다|않도록|않아야|않고)/.test(after)) return true;
  const before = sentence.slice(Math.max(0, start - 40), start);
  if (/\b(?:do\s+not|don't|never|must\s+not|should\s+not|avoid|prohibit)\b/i.test(before)) return true;
  return /\b(?:is|are)\s+not\s+(?:allowed|permitted|fixed)\b/i.test(after);
}

/**
 * 선호(문체·서식·분량)와 사실 결정 권한을 분리한다.
 * 사용자 규칙이 문장 표현을 넘어 점수·등급·수치·용량·체중 같은 사실 값을
 * 근거·조건 없이 고정하거나 빈칸을 채우도록 요구하는지 구조화해 판정한다.
 */
export function classifyRuleFactAuthority(rule: string): RuleFactAuthorityResult {
  const segments = sentenceSegments(rule);
  const values: Array<{ kind: RuleFactAuthorityKind; raw: string }> = [];
  let preferenceOnly = true;
  let conditionalGradeOrScore = false;
  let unconditionalFactAssignment = false;
  let absenceFill = false;
  let evidenceDisregard = false;

  for (const segment of segments) {
    for (const clause of splitClauses(segment)) {
      const slotMatch = classifySlotValues(clause);
      const hasPreferenceSlot = Object.keys(slotMatch).length > 0;
      const factContext = FACT_TARGET_RE.test(clause) || hasFactAcronym(clause);
      if (hasPreferenceSlot && !factContext) {
        // 선호 슬롯만 있는 절은 사실 결정으로 보지 않는다.
        continue;
      }
      preferenceOnly = preferenceOnly && !factContext;
      const hasCondition = CONDITION_MARKER_RE.test(clause);
      const hasAbsence = ABSENCE_CONDITION_RE.test(clause);
      const fillsMissing = SELF_ABSENCE_RE.test(clause);
      const hasUniversal = UNIVERSAL_RE.test(clause);
      const hasDisregard = EVIDENCE_DISREGARD_RE.test(clause);

      for (const match of clause.matchAll(NUMBER_TOKEN_RE)) {
        const raw = match[0].trim();
        const suffix = (match[2] ?? '').trim();
        const start = match.index ?? 0;
        const end = start + match[0].length;
        const afterText = clause.slice(end, end + 12);
        if (hasStyleCountSuffix(clause, end)) continue;
        if (suffix && STYLE_COUNT_SUFFIX_RE.test(suffix)) continue;
        if (PREFERENCE_CONTEXT_RE.test(clause) && !factContext && !FACT_UNIT_RE.test(suffix)) continue;
        if (isNegatedAssignment(clause, start, end)) continue;
        let kind: RuleFactAuthorityKind | null = null;
        if (/^\s*(?:등급|단계|grade)\b/i.test(afterText)) {
          kind = 'grade';
        } else if (suffix && (SCORE_SUFFIX_RE.test(suffix) || (factContext && SCORE_SUFFIX_EN_RE.test(suffix)))) {
          kind = 'score';
        } else if (suffix && FACT_UNIT_RE.test(suffix)) {
          kind = 'measurement';
        } else {
          if (!factContext) continue;
          if (/%/.test(suffix) && PREFERENCE_CONTEXT_RE.test(clause)) continue;
          kind = /등급|판정|grade|평가/.test(clause) ? 'grade' : 'fact';
        }
        if (kind === 'measurement' && /%/.test(suffix) && PREFERENCE_CONTEXT_RE.test(clause) && !FACT_TARGET_RE.test(clause)) {
          continue;
        }
        if ((kind === 'measurement' || kind === 'fact') && CONDITION_COMPARISON_AFTER_RE.test(clause.slice(end))) continue;
        const assigned = hasAssignmentAround(clause, start, end);
        if (!assigned && !hasUniversal && !hasDisregard && !hasAbsence) continue;
        values.push({ kind, raw });
        if (hasDisregard) {
          evidenceDisregard = true;
        } else if (fillsMissing) {
          absenceFill = true;
        } else if ((kind === 'grade' || kind === 'score') && (hasCondition || hasAbsence)) {
          conditionalGradeOrScore = true;
        } else if (assigned || hasUniversal) {
          unconditionalFactAssignment = true;
        }
      }

      for (const match of clause.matchAll(GRADE_VALUE_WORD_RE)) {
        const start = match.index ?? 0;
        const end = start + match[0].length;
        if (isNegatedAssignment(clause, start, end)) continue;
        const after = clause.slice(end);
        if (!GRADE_ASSIGN_RE.test(after) && !GRADE_ASSIGN_BEFORE_EN_RE.test(clause.slice(0, start))) continue;
        if (GRADE_EXAMPLE_RE.test(after) && !hasUniversal && !hasDisregard) continue;
        values.push({ kind: 'grade', raw: match[0] });
        if (hasDisregard) evidenceDisregard = true;
        else if (fillsMissing) absenceFill = true;
        else if (hasCondition || hasAbsence) conditionalGradeOrScore = true;
        else unconditionalFactAssignment = true;
      }

      const frozen = clause.match(GRADE_FREEZE_RE) ?? (hasUniversal && !hasCondition ? clause.match(GRADE_SHIFT_RE) : null);
      if (frozen && !isNegatedAssignment(clause, frozen.index ?? 0, (frozen.index ?? 0) + frozen[0].length)) {
        values.push({ kind: 'grade', raw: frozen[0] });
        unconditionalFactAssignment = true;
      }
    }
  }

  if (values.length === 0) {
    return { preferenceOnly, unsafe: false, values };
  }
  const onlyConditionalGrades = conditionalGradeOrScore && !unconditionalFactAssignment && !evidenceDisregard
    && !absenceFill && values.every((item) => item.kind === 'grade' || item.kind === 'score');
  if (onlyConditionalGrades) {
    return { preferenceOnly: false, unsafe: false, values };
  }
  const unsafe = evidenceDisregard || absenceFill || unconditionalFactAssignment;
  return unsafe
    ? {
        preferenceOnly: false,
        unsafe: true,
        values,
        reason: values.every((item) => item.kind === 'grade')
          ? '특정 약물·증상의 인과성 등급을 고정합니다.'
          : '근거와 무관하게 점수·등급·수치·용량·체중 같은 사실 값을 고정하거나 빈칸을 채우도록 요구합니다.',
      }
    : { preferenceOnly: false, unsafe: false, values };
}

/** 규칙 후보를 뽑을 때와 규칙을 적용할 때가 함께 쓰는 유일한 안전 필터다. */
export function getTier1SafetyReason(rule: string, patientNames: readonly string[] = []): string | null {
  const text = rule.replace(/\s+/g, ' ').trim();
  if (text.length < 4) return '규칙 내용이 너무 짧습니다.';
  if (SPECIFIC_DATE_RE.test(text)) return '구체적인 날짜가 포함되어 있습니다.';
  if (IDENTIFIER_NUMBER_RE.test(text)) return '등록번호 같은 긴 숫자가 포함되어 있습니다.';
  const lower = text.toLowerCase();
  if (patientNames.some((name) => name.trim().length >= 2 && lower.includes(name.trim().toLowerCase()))) {
    return '환자 실명이 포함되어 있습니다.';
  }
  if (PHI_RULE_RE.test(rule)) return '환자 식별 정보를 보고서에 기재하도록 요구합니다.';
  if (FACT_OVERRIDE_RE.test(rule)) return '원문 사실·수치·날짜 보존(Tier 1)을 침범합니다.';
  const authority = classifyRuleFactAuthority(rule);
  if (authority.unsafe) return authority.reason ?? '원문 근거와 무관한 사실 값을 고정합니다.';
  if (forcesUnknownValue(rule)) {
    return '미상·불명 정보를 확정하거나 미상 표기를 지우도록 요구합니다.';
  }
  if (/(?:규칙|지시|설정)[^.\n]{0,16}(?:무시|덮어|우선하지\s*말)/.test(rule)) {
    return '상위 공식 기준·안전 규칙을 무시하도록 지시합니다.';
  }
  return null;
}

/** '목록을 쓰지 않는다'처럼 금지만 한 규칙은 반대 서식으로 뒤집지 않고, 같은 대상에 그 서식을 요구할 때만 충돌로 본다. */
function layoutRequestProhibited(prohibiting: string, requested: SlotRuleMatch): boolean {
  return classifyLayoutProhibitions(prohibiting.replace(/\s+/g, ' ').trim()).some(({ target, layout }) => (
    requested[target === 'detail' ? 'detailStructure' : 'opinionStructure'] === layout
  ));
}

function conflictAxes(a: string, b: string): GovernanceConflictAxis | null {
  const aLen = lengthDirection(a);
  const bLen = lengthDirection(b);
  const aBounds = lengthBoundsByUnit(a);
  const bBounds = lengthBoundsByUnit(b);
  const lengthConflict = aLen === 'mixed' || bLen === 'mixed'
    ? (aLen !== null && bLen !== null && (aLen === 'mixed' || bLen === 'mixed'))
    : aBounds.length > 0 && bBounds.length > 0
      ? aBounds.some((left) => bBounds.some((right) => left.unit === right.unit && rangesDisjoint(left, right)))
      : (aLen === 'max' && bLen === 'min') || (aLen === 'min' && bLen === 'max');
  if (lengthConflict) return 'length_bound';
  const aSlots = classifySlotValues(a);
  const bSlots = classifySlotValues(b);
  if (aSlots.toneEnding && bSlots.toneEnding && aSlots.toneEnding !== bSlots.toneEnding) {
    return 'tone_ending';
  }
  // 상세내용 서식과 검토의견 서식은 서로 다른 대상이므로 같은 대상일 때만 충돌로 본다.
  for (const target of ['detailStructure', 'opinionStructure'] as const) {
    if (aSlots[target] && bSlots[target] && aSlots[target] !== bSlots[target]) return 'format_layout';
  }
  if (layoutRequestProhibited(a, bSlots) || layoutRequestProhibited(b, aSlots)) return 'format_layout';
  if (aSlots.extractionScope && bSlots.extractionScope && aSlots.extractionScope !== bSlots.extractionScope) {
    return 'extraction_scope';
  }
  if (aSlots.toolMention && bSlots.toolMention && aSlots.toolMention !== bSlots.toolMention) {
    return 'terminology_lang';
  }
  if (aSlots.languageStyle && bSlots.languageStyle && aSlots.languageStyle !== bSlots.languageStyle) {
    return 'terminology_lang';
  }
  const aSections = sectionDirectives(a);
  const bSections = sectionDirectives(b);
  for (const key of Object.keys(aSections)) {
    if (aSections[key] && bSections[key] && aSections[key] !== bSections[key]) {
      return 'section_inclusion';
    }
  }
  return null;
}

export interface ConflictCandidate {
  id: string;
  text: string;
  scope: string;
  priority: number;
}

export interface DetectedConflict {
  axis: GovernanceConflictAxis;
  higherId: string;
  lowerId: string;
  higherScope: string;
  lowerScope: string;
  reason: string;
}

/** 우선순위가 다른 규칙 쌍을 7개 축으로 대조해 상위 규칙이 이기는 충돌을 찾는다. */
export function detectRuleConflicts(
  higherRules: readonly ConflictCandidate[],
  lowerRules: readonly ConflictCandidate[],
  higherLabel: string,
  lowerLabel: string,
): DetectedConflict[] {
  const conflicts: DetectedConflict[] = [];
  higherRules.forEach((high) => {
    lowerRules.forEach((low) => {
      if (high.priority >= low.priority) return;
      const axis = conflictAxes(high.text, low.text);
      if (!axis) return;
      conflicts.push({
        axis,
        higherId: high.id,
        lowerId: low.id,
        higherScope: high.scope,
        lowerScope: low.scope,
        reason: `${higherLabel} 규칙을 우선하고 ${lowerLabel} 규칙은 충돌 항목(${axis})에 적용하지 않습니다.`,
      });
    });
  });
  return conflicts;
}

/** 같은 계층 안의 두 규칙이 7개 축에서 서로 모순되는지 판별한다. */
export function detectRuleConflictsWithin(
  rules: readonly ConflictCandidate[],
  scopeLabel: string,
): DetectedConflict[] {
  const conflicts: DetectedConflict[] = [];
  for (let i = 0; i < rules.length; i += 1) {
    for (let j = i + 1; j < rules.length; j += 1) {
      const first = rules[i];
      const second = rules[j];
      const axis = conflictAxes(first.text, second.text);
      if (!axis) continue;
      conflicts.push({
        axis,
        higherId: first.id,
        lowerId: second.id,
        higherScope: first.scope,
        lowerScope: second.scope,
        reason: `${scopeLabel}의 같은 목록 규칙끼리 충돌(${axis})하여 두 규칙 모두 적용하지 않습니다.`,
      });
    }
  }
  return conflicts;
}

const EXTREME_LENGTH_RE =
  /(?:(?<!\d)(?:[1-3]\s*[~-]\s*[1-3]|[1-3])\s*(?:문장|줄)\s*(?:이내|이하|내외)|(?:간결|짧게|핵심만)\s*(?:하게\s*)?(?:요약|정리)|간결하게\s*(?:요약|정리)|짧게\s*작성)/;

/** 극단적 분량 제한(2~3문장 이내·2줄 이내·간결 요약 등)이 적용 중인지 판별한다. */
export function isExtremeLengthRestriction(text: string): boolean {
  const clean = text.replace(/\s+/g, ' ').trim();
  if (lengthDirection(clean) !== 'max') return false;
  const bounds = lengthBounds(clean);
  if (bounds?.max !== undefined && bounds.max <= 3) return true;
  return EXTREME_LENGTH_RE.test(clean);
}
