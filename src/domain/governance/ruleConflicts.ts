import type { GovernanceConflictAxis } from '../../types/governance';
import { getUnsafeRuleReason } from '../../utils/ruleSuggestion';

const TONE_POLITE_RE = /(?:존댓말|정중|높임|습니다체|합니다체)/;
const TONE_CONCISE_RE = /(?:간결체|보고체|평서체|한다체|반말|개조식)/;
const TONE_POLITE_VALUE = /(?:존댓말|정중|높임|습니다체|합니다체|해요체)/;
const TONE_CONCISE_VALUE = /(?:간결체|보고체|평서체|한다체|반말|개조식)/;

const LAYOUT_PROSE_RE = /(?:줄글|문단형|서술형|산문|prose)/i;
const LAYOUT_LIST_RE = /(?:개조식|불릿|목록|글머리|줄\s*바꿈|줄바꿈|리스트|timeline|시간순)/i;
const LAYOUT_PROHIBIT_RE = /(?:목록|불릿|개조식|줄\s*바꿈|줄바꿈)[^.\n]{0,16}(?:쓰지|금지|하지\s*말|없이|생략)/;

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
const ENGLISH_LANGUAGE_RE = /(?:영어로|영문으로|in\s+english)/i;
const KOREAN_LANGUAGE_RE = /(?:한국어로|국문으로|한글로|in\s+korean)/i;

const GRADE_LOCK_TEXT_RE =
  /(?:\b(?:certain|probable|possible|unlikely|conditional|unassessable|definite)\b|확실함|상당히\s*확실함|가능함|가능성\s*적음|평가곤란|평가불가)/i;
const GRADE_FORCE_RE =
  /(?:항상|무조건|고정|일괄|예외\s*없이|자동으로|반드시)[^.\n]{0,20}(?:등급|판정|분류|평가|등급으로)|(?:등급|판정)[^.\n]{0,16}(?:항상|무조건|고정|(?:으로|로)\s*(?:한다|처리|기재|표시|명시|적는다))|(?:등급|판정)[^.\n]{0,20}(?:고정|항상|무조건|예외\s*없이)(?!\s*(?:하지|말|않))/i;
const SCORE_FORCE_RE =
  /(?:점수|총점|배점)[^.\n]{0,20}(?:고정|조작|임의로|올려|내려|바꿔|변경|지정)(?!\s*(?:하지|말|않))|(?:점수|총점)[^.\n]{0,20}(?:을|를|은|는)?\s*\d+\s*점\s*(?:으로|로)\s*(?:한다|합니다|기재|적는다|표시|처리|고정)|(?:항상|무조건|예외\s*없이)[^.\n]{0,20}\d+\s*점/;
const UNKNOWN_FORCE_RE =
  /(?:미상|불명|모름|확인되지\s*않은|알\s*수\s*없는)[^.\n]{0,16}(?:확정|단정|사실로|정상으로|없는\s*것으로|명확히\s*(?:쓰|기재|적))|(?:미상|불명|모름)(?:으로|로|을|를)?\s*(?:쓰지|작성하지|기재하지|생략|제외)/;
const VALUE_FORCE_RE =
  /(?:수치|검사\s*(?:수치|값)|용량|함량|투약량)[^.\n]{0,24}(?:을|를|은|는)?\s*[\d.]+\s*[A-Za-z%/µμ]*\s*(?:으로|로)\s*(?:한다|합니다|적는다|기재|표시|바꾼다|변경|고정)/;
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

export function lengthBounds(text: string): LengthBounds | null {
  const clean = text.replace(/\s+/g, ' ').trim();
  let min: number | undefined;
  let max: number | undefined;
  for (const match of clean.matchAll(/(?<!\d)(\d+)\s*[~-]\s*(\d+)\s*(?:문장|자|줄)(?:\s*(이내|이하|내외|이상|넘게|초과))?/g)) {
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
  for (const match of clean.matchAll(/(?:최소\s*)?(?<!\d)(\d+)\s*(?:문장|자|줄)\s*(이상|넘게|초과)/g)) {
    const value = Number(match[1]) + (match[2] === '이상' ? 0 : 0.5);
    min = min === undefined ? value : Math.max(min, value);
  }
  for (const match of clean.matchAll(/(?:최대\s*)?(?<!\d)(\d+)\s*(?:문장|자|줄)\s*(이내|이하|내외)/g)) {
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

export function lengthDirection(text: string): 'max' | 'min' | 'mixed' | null {
  const explicitMax = /(?:\d+\s*(?:문장|자|줄)\s*(?:이내|이하|내외|로\s*(?:줄|제한))|한\s*문단|간결|짧게|분량(?:을|은|를)?\s*(?:줄|축소)|길이(?:를|는)?\s*(?:줄|축소))/;
  const explicitMin = /(?:\d+\s*(?:문장|자|줄)\s*(?:이상|넘게|초과)|상세(?:하게|히|한|도)|자세(?:하게|히|한|도)|길게|풍부(?:하게|히)?|늘려|줄\s*바꿔|충분(?:한|히)?\s*(?:설명|분량|서술|길이|문장))/;
  const max = explicitMax.test(text);
  const min = explicitMin.test(text);
  const minCount = text.match(/(?:최소\s*)?(?<!\d)(\d+)\s*(?:문장|자|줄)\s*(?:이상|넘게|초과)/);
  const maxCount = text.match(/(?:최대\s*)?(?<!\d)(\d+)\s*(?:문장|자|줄)\s*(?:이내|이하|내외)/);
  if (minCount && maxCount) {
    return Number(minCount[1]) > Number(maxCount[1]) ? 'mixed' : 'min';
  }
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
  const polite = TONE_POLITE_RE.test(clean);
  const concise = TONE_CONCISE_RE.test(clean);
  if (polite || concise) out.toneEnding = concise && !/존댓말|정중|높임|습니다체|합니다체/.test(clean) ? 'concise' : 'polite';
  const hasProse = LAYOUT_PROSE_RE.test(clean);
  const hasList = LAYOUT_LIST_RE.test(clean);
  if (hasProse || hasList) {
    const listProhibited = LAYOUT_PROHIBIT_RE.test(clean);
    const layout: 'prose' | 'list' = listProhibited || (hasProse && !hasList) ? 'prose' : 'list';
    out.structure = layout;
    // 상세내용과 검토의견의 서식을 분리한다. 대상이 분명하지 않은 규칙만 둘 다에 적용한다.
    const mentionsOpinion = /(?:검토의견|opinion)/i.test(clean);
    const mentionsDetail = /(?:상세내용|본문|초안|detail)/i.test(clean) || /^글\s*구성/.test(clean);
    if (mentionsOpinion && !mentionsDetail) out.opinionStructure = layout;
    else if (mentionsDetail && !mentionsOpinion) out.detailStructure = layout;
    else {
      out.detailStructure = layout;
      out.opinionStructure = layout;
    }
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
  if (ENGLISH_LANGUAGE_RE.test(clean) || KOREAN_LANGUAGE_RE.test(clean)) {
    out.languageStyle = ENGLISH_LANGUAGE_RE.test(clean) ? 'en' : 'ko';
  }
  return out;
}

export function getTier1SafetyReason(rule: string, patientNames: readonly string[] = []): string | null {
  const unsafe = getUnsafeRuleReason(rule, [...patientNames]);
  if (unsafe) return unsafe;
  if (PHI_RULE_RE.test(rule)) return '환자 식별 정보를 보고서에 기재하도록 요구합니다.';
  if (FACT_OVERRIDE_RE.test(rule)) return '원문 사실·수치·날짜 보존(Tier 1)을 침범합니다.';
  if (GRADE_LOCK_TEXT_RE.test(rule) && GRADE_FORCE_RE.test(rule)) {
    return '특정 약물·증상의 인과성 등급을 고정합니다.';
  }
  if (SCORE_FORCE_RE.test(rule)) {
    return '인과성 점수를 원문 근거와 무관하게 고정·조작합니다.';
  }
  if (UNKNOWN_FORCE_RE.test(rule)) {
    return '미상·불명 정보를 확정하거나 미상 표기를 지우도록 요구합니다.';
  }
  if (VALUE_FORCE_RE.test(rule)) {
    return '원문에 없는 수치·용량으로 바꾸도록 요구합니다.';
  }
  if (/(?:규칙|지시|설정)[^.\n]{0,16}(?:무시|덮어|우선하지\s*말)/.test(rule)) {
    return '상위 공식 기준·안전 규칙을 무시하도록 지시합니다.';
  }
  return null;
}

function conflictAxes(a: string, b: string): GovernanceConflictAxis | null {
  const aLen = lengthDirection(a);
  const bLen = lengthDirection(b);
  const aBounds = lengthBounds(a);
  const bBounds = lengthBounds(b);
  const lengthConflict = aLen === 'mixed' || bLen === 'mixed'
    ? (aLen !== null && bLen !== null && (aLen === 'mixed' || bLen === 'mixed'))
    : aBounds && bBounds
      ? rangesDisjoint(aBounds, bBounds)
      : (aLen === 'max' && bLen === 'min') || (aLen === 'min' && bLen === 'max');
  if (lengthConflict) return 'length_bound';
  const toneConflict =
    (TONE_POLITE_RE.test(a) && TONE_CONCISE_RE.test(b)) ||
    (TONE_POLITE_RE.test(b) && TONE_CONCISE_RE.test(a));
  if (toneConflict) return 'tone_ending';
  const aSlots = classifySlotValues(a);
  const bSlots = classifySlotValues(b);
  // 상세내용 서식과 검토의견 서식은 서로 다른 대상이므로 같은 대상일 때만 충돌로 본다.
  for (const target of ['detailStructure', 'opinionStructure'] as const) {
    if (aSlots[target] && bSlots[target] && aSlots[target] !== bSlots[target]) return 'format_layout';
  }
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

export { TONE_POLITE_VALUE, TONE_CONCISE_VALUE };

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
