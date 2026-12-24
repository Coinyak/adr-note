import type { AdrCase, PolicyMode, ReportConfig, WritingSettings } from '../types/adr';
import {
  checkDosageInvariants,
  checkRecoveryContradiction,
  checkUnanchoredSymptoms,
} from './clinicalInvariants';
import { deriveClinicalFacts } from '../domain/evalChecklist';
import { compileRules } from '../domain/governance/ruleCompiler';
import { addNewestRuleText } from '../domain/governance/ruleOrder';
import { maskProtectedText, styleFactViolationMessages } from './protectedText';
import {
  canRewriteFinalEndingWithSuffix, endsWithEnding, replaceFinalPredicate,
  countProtectedSemanticMarkers,
  PROTECTED_SEMANTIC_MARKERS,
} from './opinionStyleSemantics';

export interface OpinionMetrics {
  chars: number;
  sentences: number;
}

export interface StyleRuleConstraints {
  exactSentences: number | null;
  maxSentences: number | null;
  maxChars: number | null;
  endingSuffix: string | null;
  polite: boolean;
  concise: boolean;
  singleParagraph: boolean;
  noBullets: boolean;
}

export interface StyleInvarianceCheck {
  ok: boolean;
  violations: string[];
  warnings: string[];
  metrics: {
    beforeChars: number;
    afterChars: number;
    beforeSentences: number;
    afterSentences: number;
  };
}

export interface DeterministicStyleResult {
  text: string;
  changed: boolean;
  needsAi: boolean;
}

export interface OpinionStylePreviewResult {
  ok: boolean;
  beforeOpinion: string;
  afterOpinion: string;
  source: 'local' | 'ai' | 'manual';
  check: StyleInvarianceCheck;
  error?: string;
}

const GRADE_PATTERNS: Array<{ grade: string; re: RegExp }> = [
  { grade: 'Certain', re: /\bcertain\b|(?<![가-힣])확실함(?![가-힣])/i },
  { grade: 'Probable', re: /\bprobable\b|(?<![가-힣])상당히\s*확실함(?![가-힣])/i },
  { grade: 'Possible', re: /\bpossible\b|(?<![가-힣])가능함(?![가-힣])/i },
  { grade: 'Unlikely', re: /\bunlikely\b|(?<![가-힣])가능성\s*적음(?![가-힣])/i },
  { grade: 'Conditional', re: /\bconditional\b|(?<![가-힣])평가곤란(?![가-힣])/i },
  { grade: 'Unassessable', re: /\bunassessable\b|(?<![가-힣])평가불가(?![가-힣])/i },
  { grade: 'Definite', re: /\bdefinite\b/i },
  { grade: 'Doubtful', re: /\bdoubtful\b/i },
];

const UNCERTAINTY_CATEGORIES: Array<{ label: string; re: RegExp }> = [
  {
    label: '미상·불명확 정보',
    re: /미상|불명확|모름|알\s*수\s*없|기억하지\s*못|확인되지\s*않|확실하지\s*않/,
  },
  {
    label: '대체원인 배제 및 해석 한계',
    re: /배제하기\s*어렵|배제할\s*수\s*없|배제되지\s*않|확정하지\s*못|단정하기\s*어렵|단정할\s*수\s*없|해석에\s*영향|해석을\s*제한|한계가\s*있/,
  },
  {
    label: '문헌·근거 미제공 명시',
    re: /문헌\s*자료(?:가|는)\s*없|제공되지\s*않|근거가\s*없/,
  },
];

const POLITE_ENDINGS: Array<[RegExp, string]> = [
  [/판단된다([.!?]?)$/gm, '판단됩니다$1'],
  [/평가된다([.!?]?)$/gm, '평가됩니다$1'],
  [/평가한다([.!?]?)$/gm, '평가합니다$1'],
  [/판단함([.!?]?)$/gm, '판단합니다$1'],
  [/평가함([.!?]?)$/gm, '평가합니다$1'],
  [/보인다([.!?]?)$/gm, '보입니다$1'],
  [/사료된다([.!?]?)$/gm, '사료됩니다$1'],
  [/권고된다([.!?]?)$/gm, '권고됩니다$1'],
  [/권고한다([.!?]?)$/gm, '권고합니다$1'],
  [/추정된다([.!?]?)$/gm, '추정됩니다$1'],
  [/확인되었다([.!?]?)$/gm, '확인되었습니다$1'],
  [/확인된다([.!?]?)$/gm, '확인됩니다$1'],
  [/관찰되었다([.!?]?)$/gm, '관찰되었습니다$1'],
  [/관찰된다([.!?]?)$/gm, '관찰됩니다$1'],
  [/나타났다([.!?]?)$/gm, '나타났습니다$1'],
  [/나타난다([.!?]?)$/gm, '나타납니다$1'],
  [/어렵다([.!?]?)$/gm, '어렵습니다$1'],
  [/없다([.!?]?)$/gm, '없습니다$1'],
  [/있다([.!?]?)$/gm, '있습니다$1'],
  [/필요하다([.!?]?)$/gm, '필요합니다$1'],
  [/타당하다([.!?]?)$/gm, '타당합니다$1'],
  [/확인됨([.!?]?)$/gm, '확인되었습니다$1'],
  [/관찰됨([.!?]?)$/gm, '관찰되었습니다$1'],
  [/가능함([.!?]?)$/gm, '가능합니다$1'],
  [/필요함([.!?]?)$/gm, '필요합니다$1'],
  [/타당함([.!?]?)$/gm, '타당합니다$1'],
  [/([가-힣])었다([.!?]?)$/gm, '$1었습니다$2'],
  [/([가-힣])였다([.!?]?)$/gm, '$1였습니다$2'],
  [/([가-힣])았다([.!?]?)$/gm, '$1았습니다$2'],
];

const CONCISE_ENDINGS: Array<[RegExp, string]> = [
  [/판단됩니다([.!?]?)$/gm, '판단된다$1'],
  [/평가됩니다([.!?]?)$/gm, '평가된다$1'],
  [/평가합니다([.!?]?)$/gm, '평가한다$1'],
  [/판단합니다([.!?]?)$/gm, '판단한다$1'],
  [/보입니다([.!?]?)$/gm, '보인다$1'],
  [/사료됩니다([.!?]?)$/gm, '사료된다$1'],
  [/권고됩니다([.!?]?)$/gm, '권고된다$1'],
  [/권고합니다([.!?]?)$/gm, '권고한다$1'],
  [/추정됩니다([.!?]?)$/gm, '추정된다$1'],
  [/확인되었습니다([.!?]?)$/gm, '확인되었다$1'],
  [/확인됩니다([.!?]?)$/gm, '확인된다$1'],
  [/관찰되었습니다([.!?]?)$/gm, '관찰되었다$1'],
  [/관찰됩니다([.!?]?)$/gm, '관찰된다$1'],
  [/나타났습니다([.!?]?)$/gm, '나타났다$1'],
  [/나타납니다([.!?]?)$/gm, '나타난다$1'],
  [/어렵습니다([.!?]?)$/gm, '어렵다$1'],
  [/없습니다([.!?]?)$/gm, '없다$1'],
  [/있습니다([.!?]?)$/gm, '있다$1'],
  [/필요합니다([.!?]?)$/gm, '필요하다$1'],
  [/타당합니다([.!?]?)$/gm, '타당하다$1'],
  [/([가-힣])었습니다([.!?]?)$/gm, '$1었다$2'],
  [/([가-힣])였습니다([.!?]?)$/gm, '$1였다$2'],
  [/([가-힣])았습니다([.!?]?)$/gm, '$1았다$2'],
  [/([가-힣])입니다([.!?]?)$/gm, '$1이다$2'],
];

function ensureSentencePeriod(value: string): string {
  const trimmed = value.trim();
  if (!trimmed) return '';
  return /[.!?]$/.test(trimmed) ? trimmed : `${trimmed}.`;
}

/** 검토의견의 공백 포함 글자 수와 문장 수를 계산한다(소수점·날짜 점 제외). */
export function countOpinionMetrics(text: string): OpinionMetrics {
  const trimmed = text.trim();
  if (!trimmed) return { chars: 0, sentences: 0 };
  // 마침표 없는 마지막 문장도 세고, 출처만 적은 괄호는 문장으로 세지 않는다.
  const sentences = trimmed.replace(/\([^()]*\)|\[[^\[\]]*\]/g, '').split(/[.!?]+(?=\s|$)|\n+/).filter((part) => /[가-힣A-Za-z]/.test(part));
  return {
    chars: trimmed.length,
    sentences: Math.max(1, sentences.length),
  };
}

/** 표현 규칙 문자열에서 문장 수·글자 수·어미·문단 제약을 추출한다. */
export function parseStyleRuleConstraints(ruleText: string): StyleRuleConstraints {
  const rule = ruleText.trim();
  const maxSentMatch = rule.match(/(?:정확히\s*)?(\d+)\s*문장\s*(?:이내|이하|미만)/);
  const exactSentMatch = maxSentMatch ? null : rule.match(/(\d+)\s*문장/);
  const maxCharMatch = rule.match(/(\d+)\s*자\s*(?:이내|이하|미만)/);
  const endingMatch = rule.match(
    /[‘'“"]([^‘'“"\n]{1,25})[’'”"]\s*(?:으?로)\s*(?:끝|마무리|맺)/,
  );
  const polite = /(존댓말|정중|높임|습니다|됩니다|평가합니다|판단됩니다)/.test(rule);
  const concise = !polite && /(간결체|보고체|평서체|한다체|~다\.)/.test(rule);
  const singleParagraph = /(한\s*문단|단일\s*문단|줄글)/.test(rule);
  const noBullets = /(목록\s*없이|표나\s*목록\s*없이|개조식\s*금지|번호\s*없이)/.test(rule);

  return {
    exactSentences: exactSentMatch ? Number(exactSentMatch[1]) : null,
    maxSentences: maxSentMatch ? Number(maxSentMatch[1]) : null,
    maxChars: maxCharMatch ? Number(maxCharMatch[1]) : null,
    endingSuffix: endingMatch ? ensureSentencePeriod(endingMatch[1]) : null,
    polite,
    concise,
    singleParagraph,
    noBullets,
  };
}

/** 사용자가 직접 고친 검토의견 전후 차이에서 어미·문단 규칙 문구를 제안한다(AI 미호출). */
export function suggestEndingRuleFromDiff(
  beforeOpinion: string,
  afterOpinion: string,
): string {
  const before = beforeOpinion.trim();
  const after = afterOpinion.trim();
  if (!before || !after || before === after) return '';
  const beforeTail = before.match(/([가-힣]{2,12}[.!?]?)$/)?.[1] ?? '';
  const afterTail = after.match(/([가-힣]{2,12}[.!?]?)$/)?.[1] ?? '';
  if (afterTail && ensureSentencePeriod(beforeTail) !== ensureSentencePeriod(afterTail)) {
    return `검토의견의 마지막 문장을 '${ensureSentencePeriod(afterTail)}'로 끝냅니다.`;
  }
  if (before.includes('\n') && !after.includes('\n')) {
    return '검토의견은 줄바꿈 없이 한 문단으로 씁니다.';
  }
  return '';
}

function splitPreservingTerminal(sentence: string, map: Array<[RegExp, string]>): string {
  let out = sentence.trim();
  for (const [re, rep] of map) {
    if (re.test(out)) {
      out = out.replace(re, rep);
      break;
    }
  }
  return out;
}

function transformSentenceEndings(text: string, map: Array<[RegExp, string]>): string {
  const masked = text.replace(/\d+(?:\.\d+)+/g, (m) => m.replace(/\./g, '\uE002'));
  // 문장 사이 공백·줄바꿈(문단 구분 포함)은 구분자로 보존하고 문장 끝만 바꾼다.
  const parts = masked.split(/(?<=[.!?])(\s+)/);
  const converted = parts
    .map((part, index) => (index % 2 === 1 ? part : splitPreservingTerminal(part, map)))
    .join('');
  return converted.replace(/\uE002/g, '.');
}

type FinalEndingResult = { text: string; status: 'satisfied' | 'applied' | 'blocked' };

function replaceFinalEnding(text: string, endingSuffix: string): FinalEndingResult {
  const trimmed = text.trim();
  if (!trimmed) return { text: '', status: 'satisfied' };
  if (endsWithEnding(trimmed, endingSuffix)) return { text: trimmed, status: 'satisfied' };
  if (!canRewriteFinalEndingWithSuffix(trimmed, endingSuffix)) {
    return { text: trimmed, status: 'blocked' };
  }
  const replaced = replaceFinalPredicate(trimmed, ensureSentencePeriod(endingSuffix));
  if (replaced === trimmed) return { text: trimmed, status: 'blocked' };
  return { text: replaced, status: 'applied' };
}

/**
 * 사실·등급·불확실성을 건드리지 않고 로컬에서 결정적으로 바꿀 수 있는 표현(어미·존댓말/보고체·한 문단·목록 제거)을 적용한다.
 * 문장 수·글자 수 압축이나 자유 형식 지시는 needsAi=true로 표시해 AI 문체 재작성 경로로 넘긴다.
 */
export function applyDeterministicOpinionStyle(
  opinion: string,
  ruleText: string,
): DeterministicStyleResult {
  const trimmed = opinion.trim();
  const rule = ruleText.trim();
  if (!trimmed) return { text: '', changed: false, needsAi: false };
  if (!rule) return { text: trimmed, changed: false, needsAi: false };

  const constraints = parseStyleRuleConstraints(rule);
  const { masked, restore } = maskProtectedText(trimmed);
  let next = masked;

  if (constraints.noBullets) {
    next = next.replace(/^\s*(?:[-•*]|\d+\.)\s+/gm, '');
  }
  if (constraints.singleParagraph) {
    next = next.replace(/\s*\r?\n+\s*/g, ' ').trim();
  }
  if (constraints.polite) {
    next = transformSentenceEndings(next, POLITE_ENDINGS);
  } else if (constraints.concise) {
    next = transformSentenceEndings(next, CONCISE_ENDINGS);
  }
  if (constraints.endingSuffix) {
    const ending = replaceFinalEnding(next, constraints.endingSuffix);
    if (ending.status === 'blocked') {
      // 의미가 바뀌는 어미 변경은 적용하지 않고 원문을 그대로 두어 AI 검토·확인으로 넘긴다.
      return { text: trimmed, changed: false, needsAi: true };
    }
    next = ending.text;
  }
  next = restore(next);

  const metrics = countOpinionMetrics(next);
  const needsCompression =
    (constraints.exactSentences !== null && metrics.sentences !== constraints.exactSentences) ||
    (constraints.maxSentences !== null && metrics.sentences > constraints.maxSentences) ||
    (constraints.maxChars !== null && metrics.chars > constraints.maxChars);
  const hasDeterministicRule = Boolean(
    constraints.endingSuffix ||
      constraints.polite ||
      constraints.concise ||
      constraints.singleParagraph ||
      constraints.noBullets,
  );
  const endingUnsatisfied = Boolean(
    constraints.endingSuffix && !endsWithEnding(next, constraints.endingSuffix),
  );

  return {
    text: next,
    changed: next !== trimmed,
    needsAi: needsCompression || endingUnsatisfied || !hasDeterministicRule,
  };
}

function extractGradesInText(text: string): Set<string> {
  const found = new Set<string>();
  for (const { grade, re } of GRADE_PATTERNS) {
    if (re.test(text)) found.add(grade);
  }
  return found;
}

function extractGradeFromLabel(label: string): string | null {
  for (const { grade, re } of GRADE_PATTERNS) {
    if (re.test(label)) return grade;
  }
  return null;
}

function findNearestGradeNearDrug(
  text: string,
  drugBase: string,
  otherDrugBases: string[],
): string[] {
  const lower = text.toLowerCase();
  const needle = drugBase.toLowerCase();
  const otherNeedles = otherDrugBases
    .map((d) => d.trim().toLowerCase())
    .filter((d) => d.length >= 2 && d !== needle);
  const matched: string[] = [];
  let idx = lower.indexOf(needle);
  while (idx >= 0) {
    const startAfterDrug = idx + needle.length;
    const sentenceEnd = text.indexOf('.', startAfterDrug);
    let windowEnd = sentenceEnd >= 0 ? Math.min(sentenceEnd + 1, idx + 180) : idx + 180;
    for (const other of otherNeedles) {
      const otherIdx = lower.indexOf(other, startAfterDrug);
      if (otherIdx >= 0 && otherIdx < windowEnd) {
        windowEnd = otherIdx;
      }
    }
    const snippet = text.slice(idx, windowEnd);
    let bestGrade: string | null = null;
    let bestPos = Infinity;
    for (const { grade, re } of GRADE_PATTERNS) {
      const m = re.exec(snippet);
      if (m && m.index < bestPos) {
        bestPos = m.index;
        bestGrade = grade;
      }
    }
    if (bestGrade && !matched.includes(bestGrade)) {
      matched.push(bestGrade);
    }
    idx = lower.indexOf(needle, startAfterDrug);
  }
  return matched;
}

/**
 * 표현만 다듬기 결과에서 약물별 인과성 등급·미상/불확실성 표현이 유지되는지 검증한다.
 * 등급 변경이나 불확실성 삭제가 감지되면 ok=false로 적용을 차단한다.
 */
export function validateStyleOnlyRewrite(params: {
  beforeCase: AdrCase;
  beforeOpinion: string;
  afterOpinion: string;
  ruleText?: string;
}): StyleInvarianceCheck {
  const before = params.beforeOpinion.trim();
  const after = params.afterOpinion.trim();
  const beforeMetrics = countOpinionMetrics(before);
  const afterMetrics = countOpinionMetrics(after);
  const violations: string[] = [];
  const warnings: string[] = [];

  if (!after) {
    violations.push('변경 후 검토의견이 비어 있습니다.');
  }

  const beforeGrades = extractGradesInText(before);
  if (beforeGrades.size === 0) {
    const fallbackWho = extractGradeFromLabel(params.beforeCase.evalSummary.who || '');
    if (fallbackWho) beforeGrades.add(fallbackWho);
  }
  const afterGrades = extractGradesInText(after);

  for (const g of afterGrades) {
    if (!beforeGrades.has(g)) {
      violations.push(`기존 판정에 없던 인과성 등급(${g})이 새로 생겼습니다.`);
    }
  }
  for (const g of beforeGrades) {
    if (!afterGrades.has(g)) {
      violations.push(`기존 인과성 등급(${g})이 빠졌습니다.`);
    }
  }

  // 다중 의심약 쌍이 원문에 모두 언급되어 있었다면 약물별 등급 매칭도 유지되어야 한다.
  const trackedPairs = (params.beforeCase.evalSummary.pairEvals || [])
    .flatMap((pair) => {
      const drugBase = pair.drug.split(/[(\s+/,]/)[0].trim();
      const grade = extractGradeFromLabel(pair.who || '');
      if (
        drugBase.length < 2 ||
        !grade ||
        !before.toLowerCase().includes(drugBase.toLowerCase()) ||
        !beforeGrades.has(grade)
      ) {
        return [];
      }
      return [{ drugBase, grade }];
    });
  const distinctPairGrades = new Set(trackedPairs.map((item) => item.grade));
  if (trackedPairs.length >= 2 && distinctPairGrades.size >= 2 && after) {
    const allDrugBases = trackedPairs.map((item) => item.drugBase);
    for (const pair of trackedPairs) {
      if (!after.toLowerCase().includes(pair.drugBase.toLowerCase())) {
        violations.push(`의심약(${pair.drugBase}) 언급이 누락되었습니다.`);
        continue;
      }
      const nearGrades = findNearestGradeNearDrug(after, pair.drugBase, allDrugBases);
      if (nearGrades.length > 0 && !nearGrades.includes(pair.grade)) {
        violations.push(
          `${pair.drugBase}의 등급(${pair.grade})이 ${nearGrades.join('/')}로 바뀌었습니다.`,
        );
      }
    }
  }

  if (before && after) {
    for (const marker of PROTECTED_SEMANTIC_MARKERS) {
      if (countProtectedSemanticMarkers(before, marker.kind) > countProtectedSemanticMarkers(after, marker.kind)) {
        violations.push(`기존의 ${marker.label} 표현이 유지되지 않았습니다.`);
      }
    }
    for (const cat of UNCERTAINTY_CATEGORIES) {
      if (cat.re.test(before) && !cat.re.test(after)) {
        violations.push(`기존의 불확실성 표현(${cat.label})이 삭제되었습니다.`);
      }
    }
    // 문체만 바꿀 때 수치·단위·날짜·인용문은 그대로 남아야 하고, 없던 사실 값이 새로 생기면 안 된다.
    violations.push(...styleFactViolationMessages(before, after));
    // 원문에 있던 약물명은 문체 변환 뒤에도 유지되어야 한다.
    const drugs = [
      ...(params.beforeCase.suspectRows || []).map((row) => row.drug),
      ...(params.beforeCase.concomRows || []).map((row) => row.drug),
    ]
      .map((drug) => drug.split(/[(\s+/,]/)[0].trim())
      .filter((drug) => drug.length >= 2);
    for (const drug of Array.from(new Set(drugs))) {
      if (before.toLowerCase().includes(drug.toLowerCase()) && !after.toLowerCase().includes(drug.toLowerCase())) {
        violations.push(`의약품명(${drug})이 누락되었습니다.`);
      }
    }
  }

  const adrRows = params.beforeCase.adrRows || [];
  const suspectRows = params.beforeCase.suspectRows || [];
  const sourceText = [params.beforeCase.detail, params.beforeCase.rawEmr, before]
    .filter((s) => typeof s === 'string' && s.trim().length > 0)
    .join('\n');
  if (sourceText && after) {
    const dosageCheck = checkDosageInvariants(sourceText, after);
    violations.push(...dosageCheck.violations);
    warnings.push(...dosageCheck.warnings);

    const allowedSymptoms = adrRows.map((row) => row.term).filter(Boolean);
    violations.push(...checkUnanchoredSymptoms(sourceText, after, allowedSymptoms));
  }
  if (after) {
    const canDeriveFacts = adrRows.length > 0 && suspectRows.length > 0;
    const facts = canDeriveFacts ? deriveClinicalFacts(params.beforeCase) : null;
    violations.push(...checkRecoveryContradiction(after, facts?.dechallengeImproved));
  }

  if (params.ruleText?.trim()) {
    const constraints = parseStyleRuleConstraints(params.ruleText);
    if (constraints.maxChars !== null && afterMetrics.chars > constraints.maxChars) {
      warnings.push(
        `글자 수 상한(${constraints.maxChars}자)을 초과했습니다(현재 ${afterMetrics.chars}자).`,
      );
    }
    if (constraints.exactSentences !== null && afterMetrics.sentences !== constraints.exactSentences) {
      warnings.push(
        `요청한 ${constraints.exactSentences}문장과 다릅니다(현재 ${afterMetrics.sentences}문장).`,
      );
    }
    if (constraints.maxSentences !== null && afterMetrics.sentences > constraints.maxSentences) {
      warnings.push(
        `문장 수 상한(${constraints.maxSentences}문장)을 초과했습니다(현재 ${afterMetrics.sentences}문장).`,
      );
    }
    if (constraints.endingSuffix && !endsWithEnding(after, constraints.endingSuffix)) {
      warnings.push(`마지막 문장이 '${constraints.endingSuffix}'로 끝나지 않았습니다.`);
    }
  }

  return {
    ok: violations.length === 0,
    violations,
    warnings,
    metrics: {
      beforeChars: beforeMetrics.chars,
      afterChars: afterMetrics.chars,
      beforeSentences: beforeMetrics.sentences,
      afterSentences: afterMetrics.sentences,
    },
  };
}

export interface OpinionStyleRuleContext {
  reportConfig: ReportConfig;
  reportRules?: readonly string[];
  ruleText: string;
  policy?: PolicyMode;
  writingSettings?: WritingSettings;
  patientNames?: readonly string[];
}

function compileOpinionStyleRules(params: OpinionStyleRuleContext) {
  return compileRules({
    reportConfig: params.reportConfig,
    caseRules: addNewestRuleText(params.reportRules ?? [], params.ruleText.trim()),
    policy: params.policy ?? 'clinical',
    writingSettings: params.writingSettings,
    patientNames: params.patientNames ?? [],
    requestScope: 'review',
  });
}

/** 새 표현 규칙이 RuleCompiler의 Tier 1 안전 필터와 우선순위 충돌을 통과하는지 확인한다. */
export function getOpinionStyleRuleBlockReason(params: OpinionStyleRuleContext): string | null {
  const compiled = compileOpinionStyleRules(params);
  const cleanRule = params.ruleText.replace(/\s+/g, ' ').trim();
  const blocked = compiled.notApplied.find((item) => item.scope === 'case' && item.text === cleanRule);
  if (blocked) return blocked.reason;
  const applied = compiled.applied.some((item) => item.scope === 'case' && item.text === cleanRule);
  return applied ? null : '상위 규칙과 충돌해 이 표현 규칙을 적용할 수 없습니다.';
}

/** 안전 필터·우선순위에서 차단된 표현 규칙 미리보기 결과를 만든다. */
export function buildBlockedOpinionStylePreview(
  baseOpinion: string,
  violation: string,
): OpinionStylePreviewResult {
  const metrics = countOpinionMetrics(baseOpinion);
  return {
    ok: true,
    beforeOpinion: baseOpinion,
    afterOpinion: baseOpinion,
    source: 'local',
    check: {
      ok: false,
      violations: [violation],
      warnings: [],
      metrics: {
        beforeChars: metrics.chars,
        afterChars: metrics.chars,
        beforeSentences: metrics.sentences,
        afterSentences: metrics.sentences,
      },
    },
  };
}

/** 표·등급 재평가 없이 검토의견 표현만 다시 쓰는 전용 시스템 프롬프트를 생성한다. */
export function buildOpinionStyleSystemPrompt(params: {
  curCase: AdrCase;
  baseOpinion: string;
  ruleText: string;
  reportConfig: ReportConfig;
  reportRules?: string[];
  policy?: PolicyMode;
  writingSettings?: WritingSettings;
  patientNames?: string[];
}): string {
  const { curCase, baseOpinion, ruleText } = params;
  const fixedPairs = (curCase.evalSummary.pairEvals || [])
    .filter((pair) => pair.drug || pair.term)
    .map((pair) => `- ${pair.drug || '(약물)'} × ${pair.term || '(이상반응)'}: ${pair.who || '미평가'}`)
    .join('\n');
  const ruleBlock = compileOpinionStyleRules(params).promptBlock;

  return [
    '너는 약물이상반응(ADR) 보고서의 한국어 검토의견 문체·분량 편집기다.',
    '[절대 불변 원칙 — 재평가 금지]',
    '- 이번 요청은 "표현만 다듬기"다. 새로운 임상 평가나 표 수정, 인과성 등급 재판정을 절대 수행하지 않는다.',
    '- 원문 검토의견과 고정된 판정 요약에 있는 약물별 인과성 등급(예: Certain, Probable, Possible 등), 시간관계, 재노출 결과, 미상/불명확/대체원인 배제 한계, 문헌 미제공 사실을 단 한 가지도 바꾸거나 생략·승격·강등하지 않는다.',
    '- 응답 JSON에는 반드시 {"opinion": "..."} 필드 하나만 반환한다. adrRows, suspectRows, concomRows, causality, detail은 포함하지 않는다.',
    '[고정된 현재 판정]',
    `사례 대표 WHO-UMC: ${curCase.evalSummary.who || '미평가'}`,
    fixedPairs ? `쌍별 판정:\n${fixedPairs}` : '',
    `[적용할 새 표현 규칙]\n- ${ruleText.trim()}`,
    ruleBlock,
    `[원본 검토의견]\n${baseOpinion.trim()}`,
    '답변 끝에는 반드시 아래 형식의 JSON 블록 하나만 붙인다.\n```adr-update\n{"opinion":"수정된 검토의견"}\n```',
  ]
    .filter(Boolean)
    .join('\n\n');
}
