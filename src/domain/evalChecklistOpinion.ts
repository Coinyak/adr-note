import type { AdrCase, CausalityChecklistItem } from '../types/adr';
import { canonicalDrugText, compareParentheticals, drugNameMatches, extractStrengthSet } from '../utils/drugNameMatch';
import {
  canSafelySyncWhoMention,
  sentenceAround,
  type SyncPairTarget,
} from './opinionGradeContext';
import {
  comparedMention,
  normalizeWhoGradeToken,
  otherValuesNotice,
  parseOpinionScaleMentions,
  type ScaleMention,
  type WhoMention,
} from './opinionGradeParser';
import {
  applyTextEdits,
  hasOverlappingEdits,
  reconcileScaleText,
  type FieldConflict,
  type FieldOutcome,
  type OpinionTextEdit,
} from './scaleOpinionReconcile';
import { SCALE_TOTAL_INCOMPLETE, SCALE_TOTAL_UNCOMPUTED } from './scaleTotal';

export type { OpinionTextEdit };

/** 앱의 대표 쌍 선택용 등급 순서. */
export const WHO_GRADE_ORDER = [
  'Unassessable',
  'Unlikely',
  'Conditional',
  'Possible',
  'Probable',
  'Certain',
] as const;

/** Extracts canonical WHO-UMC key from English/Korean label strings. */
export function extractWhoKey(whoText: string): string | null {
  const s = (whoText || '').trim();
  if (!s || s === '미평가') return null;
  if (/unassessable/i.test(s) || /평가불가/.test(s)) return 'Unassessable';
  if (/conditional/i.test(s) || /평가곤란|조건부/.test(s)) return 'Conditional';
  if (/unlikely/i.test(s) || /가능성\s*적음/.test(s)) return 'Unlikely';
  if (/probable/i.test(s) || /상당히\s*확실함/.test(s)) return 'Probable';
  if (/possible/i.test(s) || /가능함/.test(s)) return 'Possible';
  if (/certain/i.test(s) || /확실함/.test(s)) return 'Certain';
  return null;
}

export function formatCausalityScaleSummary(score: number, grade: string): string {
  const clean = (grade || '').trim();
  if (!clean || clean === 'Unassessable' || clean === '평가불가') {
    return '평가불가 (정보 부족)';
  }
  return `${score}점 (${clean})`;
}

export const WHO_KO_LABEL: Record<string, string> = {
  Certain: '확실함',
  Probable: '상당히 확실함',
  Possible: '가능함',
  Unlikely: '가능성 적음',
  Conditional: '평가곤란',
  Unassessable: '평가불가',
};

function pairWhoGrades(evalSummary: AdrCase['evalSummary']): string[] {
  return (evalSummary.pairEvals || [])
    .map((pair) => extractWhoKey(pair.who))
    .filter((key): key is string => Boolean(key));
}

function pairScaleKey(value?: string): string | null {
  const text = (value || '').trim();
  if (!text || text === '미평가') return null;
  if (text.includes('평가불가')) return '평가불가';
  if (text.startsWith(SCALE_TOTAL_INCOMPLETE)) return SCALE_TOTAL_INCOMPLETE;
  if (text.startsWith(SCALE_TOTAL_UNCOMPUTED)) return SCALE_TOTAL_UNCOMPUTED;
  return text.match(/(-?\d+)\s*점/)?.[1] ?? null;
}

function pairScaleKeys(evalSummary: AdrCase['evalSummary'], field: 'kor' | 'naranjo'): string[] {
  return (evalSummary.pairEvals || [])
    .map((pair) => pairScaleKey(pair[field]))
    .filter((key): key is string => Boolean(key));
}

export interface OpinionCausalityConflict {
  pairKey: string;
  term: string;
  drug: string;
  field: 'who' | 'kor' | 'naranjo';
  found: string;
  expected: string;
  sentence: string;
  reason: string;
  applied: boolean;
  autoFixable?: boolean;
  warningText?: string;
  spanStart?: number;
  spanEnd?: number;
  edits?: OpinionTextEdit[];
}

export function conflictTargetSignature(
  conflict: Pick<OpinionCausalityConflict, 'pairKey' | 'field' | 'found' | 'expected' | 'sentence' | 'spanStart' | 'spanEnd'>,
): string {
  const base = [conflict.pairKey, conflict.field, conflict.found, conflict.expected, conflict.sentence];
  return conflict.spanStart !== undefined && conflict.spanEnd !== undefined
    ? JSON.stringify([...base, conflict.spanStart, conflict.spanEnd])
    : JSON.stringify(base);
}

export interface ReconcileOpinionOptions {
  apply?: boolean;
  allowedTargetSignatures?: ReadonlySet<string>;
}

export interface ReconcileOpinionResult {
  opinion: string;
  warnings: string[];
  conflicts: OpinionCausalityConflict[];
}

function normalizeName(value: string): string {
  return value.toLowerCase().replace(/\s+/g, '').replace(/[()]/g, '');
}

function nameTokens(name: string): string[] {
  const normalized = normalizeName(name);
  const base = normalized.split(/[+/,·]/)[0] ?? normalized;
  return Array.from(new Set([normalized, base, base.replace(/(\d+(?:\.\d+)?(?:mg|g|mcg|ml|iu).*)$/i, '')]))
    .filter((token) => token.length >= 2);
}

/** 문장이 가리키는 쌍. 약과 이상반응 이름으로 하나를 고를 수 없거나 명시 함량·괄호 정보가 충돌하면 null이다. */
export function matchPairForSentence<T extends { drug: string; term: string }>(sentence: string, pairs: readonly T[]): T | null {
  const sentenceNorm = normalizeName(sentence);
  const sentenceCanon = canonicalDrugText(sentence);
  const sentenceStrengths = extractStrengthSet(sentence);
  const matches = pairs.map((pair) => {
    const termMatch = nameTokens(pair.term).some((token) => sentenceNorm.includes(token));
    const pairStrengths = extractStrengthSet(pair.drug);
    const strengthConflict = sentenceStrengths.length > 0
      && pairStrengths.length > 0
      && !pairStrengths.some((strength) => sentenceStrengths.includes(strength));
    const parenConflict = compareParentheticals(sentence, pair.drug) === 'conflict';
    const drugConflict = strengthConflict || parenConflict;
    const pairCanon = canonicalDrugText(pair.drug);
    const exactDrug = !drugConflict && Boolean(pairCanon) && (
      drugNameMatches(sentenceCanon, pairCanon)
      || (normalizeName(pair.drug).length >= 2 && sentenceNorm.includes(normalizeName(pair.drug)))
    );
    const baseDrug = !drugConflict && nameTokens(pair.drug).some((token) => sentenceNorm.includes(token));
    const drugMatch = exactDrug || baseDrug;
    return { pair, termMatch, exactDrug, drugMatch, drugConflict };
  });
  const exactBoth = matches.filter((item) => item.termMatch && item.exactDrug);
  if (exactBoth.length === 1) return exactBoth[0].pair;
  if (exactBoth.length > 1) return null;
  const both = matches.filter((item) => item.termMatch && item.drugMatch);
  if (both.length === 1) return both[0].pair;
  if (both.length > 1) return null;
  const exactOnly = matches.filter((item) => item.exactDrug);
  if (exactOnly.length === 1) return exactOnly[0].pair;
  const partial = matches.filter((item) => !item.drugConflict && (item.termMatch || item.drugMatch));
  return partial.length === 1 ? partial[0].pair : null;
}

export function splitSentencesKeepingSeparators(text: string): Array<{ sentence: string; separator: string }> {
  const parts: Array<{ sentence: string; separator: string }> = [];
  let last = 0;
  for (const match of text.matchAll(/(?<=[.!?。])\s+|(?<=[^\n])\n+/g)) {
    const start = match.index ?? 0;
    if (start > last) parts.push({ sentence: text.slice(last, start), separator: match[0] });
    last = start + match[0].length;
  }
  if (last < text.length) parts.push({ sentence: text.slice(last), separator: '' });
  return parts;
}

function reconcileWhoText(
  text: string,
  expectedRaw: string,
  mentions: readonly WhoMention[],
  targetPair?: SyncPairTarget,
): FieldOutcome {
  const targetWho = extractWhoKey(expectedRaw) || normalizeWhoGradeToken(expectedRaw);
  if (!targetWho) return {};
  const targetKo = WHO_KO_LABEL[targetWho];
  const finalMention = comparedMention(
    mentions,
    (mention) => !mention.internalMismatch && mention.clinicalParen?.kind !== 'mixed' && mention.canonicalKey === targetWho,
  );
  if (!finalMention) return {};

  const sentence = sentenceAround(text, finalMention.start, finalMention.end);
  const found = finalMention.displayFound;
  const { enPart, koPart } = finalMention;

  // 1) 한영 병기 내부 모순 또는 등급·근거 혼합 괄호는 항상 직접 확인으로 남긴다.
  if (finalMention.internalMismatch || finalMention.clinicalParen?.kind === 'mixed') {
    const reason = finalMention.internalMismatch
      ? `검토의견의 WHO-UMC(${found}) 한국어 표기와 영문 표기가 서로 다르며 최종 평가표(${targetWho})와 일치하지 않습니다.`
      : `검토의견의 WHO-UMC(${found}) 괄호에 등급과 임상 근거가 함께 있어 직접 확인해 주세요.`;
    return {
      conflict: {
        found,
        expected: expectedRaw,
        sentence,
        reason,
        autoFixable: false,
        spanStart: finalMention.unitStart,
        spanEnd: finalMention.unitEnd,
        edits: [],
      },
    };
  }

  // 2) 평가표와 일치하는 경우 (단, 동의어 정규화 `조건부`→`평가곤란`은 독립 문장이고 충돌 없을 때만)
  if (finalMention.canonicalKey === targetWho) {
    if (koPart && targetKo && koPart.text !== targetKo && canSafelySyncWhoMention(text, finalMention, mentions, targetPair)) {
      return { synonymEdit: { start: koPart.start, end: koPart.end, value: targetKo } };
    }
    return {};
  }

  // 3) 평가표와 불일치하는 경우: 복수 서로 다른 등급이 있으면 자동 치환하지 않는다.
  const distinctKeys = new Set(mentions.map((m) => m.canonicalKey).filter(Boolean));
  const safe = distinctKeys.size === 1 && canSafelySyncWhoMention(text, finalMention, mentions, targetPair);
  const edits: OpinionTextEdit[] = [];
  if (enPart && enPart.text !== targetWho) {
    edits.push({ start: enPart.start, end: enPart.end, value: targetWho });
  }
  if (koPart && targetKo && koPart.text !== targetKo) {
    edits.push({ start: koPart.start, end: koPart.end, value: targetKo });
  }
  edits.sort((a, b) => a.start - b.start);
  const autoFixable = safe && edits.some((edit) => text.slice(edit.start, edit.end) !== edit.value);
  return {
    conflict: {
      found,
      expected: expectedRaw,
      sentence,
      reason: `검토의견의 WHO-UMC(${found})가 최종 평가표(${targetWho})와 다릅니다.`,
      autoFixable,
      spanStart: finalMention.unitStart,
      spanEnd: finalMention.unitEnd,
      edits: autoFixable ? edits : [],
    },
  };
}

type ScaleField = 'who' | 'kor' | 'naranjo';
type FieldSpec = { field: ScaleField; expected: string; items?: readonly CausalityChecklistItem[] };

function shiftEdits(edits: readonly OpinionTextEdit[] | undefined, offset: number): OpinionTextEdit[] {
  return (edits ?? []).map((edit) => ({ ...edit, start: edit.start + offset, end: edit.end + offset }));
}

function otherValuesInParsed(
  field: ScaleField,
  expected: string,
  whoMentions: readonly WhoMention[],
  scaleMentions: readonly ScaleMention[],
): string | null {
  if (field === 'who') {
    const key = extractWhoKey(expected);
    return key
      ? otherValuesNotice(
        'WHO-UMC',
        whoMentions.map((m) => ({ key: m.canonicalKey, display: m.displayFound })),
        key,
      )
      : null;
  }
  const expectedScore = expected.match(/(-?\d+)\s*점/)?.[1];
  if (!expectedScore) return null;
  return otherValuesNotice(
    field === 'kor' ? '한국형' : 'Naranjo',
    scaleMentions.map((m) => ({ key: `${m.score}점`, display: `${m.score}점` })),
    `${expectedScore}점`,
  );
}

function collectSlicePlan(
  sliceText: string,
  baseOffset: number,
  fields: ReadonlyArray<FieldSpec>,
  apply: boolean,
  pairKey: string,
  allowedTargetSignatures?: ReadonlySet<string>,
  targetPair?: SyncPairTarget,
): {
  conflicts: Array<FieldConflict & { field: ScaleField; applied: boolean }>;
  synonymEdits: OpinionTextEdit[];
  notices: string[];
} {
  // 단일 패스 척도 귀속 파싱: 타 척도 점수·등급 단독 언급을 먼저 소유시킨 뒤 WHO를 추출한다.
  const parsed = parseOpinionScaleMentions(sliceText);
  const conflicts: Array<FieldConflict & { field: ScaleField; applied: boolean }> = [];
  const synonymEdits: OpinionTextEdit[] = [];
  const notices: string[] = [];

  for (const { field, expected, items } of fields) {
    if ((!expected || expected === '미평가') && !items?.length) continue;
    const outcome = field === 'who'
      ? reconcileWhoText(sliceText, expected, parsed.who, targetPair)
      : reconcileScaleText(
        sliceText,
        field,
        expected,
        items,
        field === 'kor'
          ? { scores: parsed.kor, gradeOnly: parsed.korGradeOnly }
          : { scores: parsed.naranjo, gradeOnly: parsed.naranjoGradeOnly },
        targetPair,
      );
    if (outcome.conflict) {
      const shiftedStart = outcome.conflict.spanStart !== undefined ? outcome.conflict.spanStart + baseOffset : undefined;
      const shiftedEnd = outcome.conflict.spanEnd !== undefined ? outcome.conflict.spanEnd + baseOffset : undefined;
      const shiftedEdits = shiftEdits(outcome.conflict.edits, baseOffset);
      const signature = conflictTargetSignature({
        pairKey,
        field,
        found: outcome.conflict.found,
        expected: outcome.conflict.expected,
        sentence: outcome.conflict.sentence,
        spanStart: shiftedStart,
        spanEnd: shiftedEnd,
      });
      const legacySignature = conflictTargetSignature({
        pairKey,
        field,
        found: outcome.conflict.found,
        expected: outcome.conflict.expected,
        sentence: outcome.conflict.sentence,
      });
      const allowed = !allowedTargetSignatures
        || allowedTargetSignatures.has(signature)
        || allowedTargetSignatures.has(legacySignature);
      const canApply = apply && allowed && outcome.conflict.autoFixable && shiftedEdits.length > 0;
      conflicts.push({
        field,
        ...outcome.conflict,
        spanStart: shiftedStart,
        spanEnd: shiftedEnd,
        edits: shiftedEdits,
        applied: canApply,
      });
    } else {
      const notice = otherValuesInParsed(field, expected, parsed.who, field === 'kor' ? parsed.kor : parsed.naranjo);
      if (notice) notices.push(notice);
      if (outcome.synonymEdit) synonymEdits.push(...shiftEdits([outcome.synonymEdit], baseOffset));
    }
  }
  return { conflicts, synonymEdits, notices };
}

function finalizeAtomicEdits(
  original: string,
  allConflicts: OpinionCausalityConflict[],
  synonymEdits: OpinionTextEdit[],
  apply: boolean,
): string {
  const acceptedEdits: OpinionTextEdit[] = [];
  for (const conflict of allConflicts) {
    if (!conflict.applied || !conflict.edits?.length) continue;
    if (hasOverlappingEdits([...acceptedEdits, ...conflict.edits])) {
      conflict.applied = false;
      continue;
    }
    acceptedEdits.push(...conflict.edits);
  }
  if (apply && acceptedEdits.length > 0) return applyTextEdits(original, acceptedEdits);
  if (allConflicts.length === 0 && synonymEdits.length > 0 && !hasOverlappingEdits(synonymEdits)) {
    return applyTextEdits(original, synonymEdits);
  }
  return original;
}

export function reconcileOpinionCausality(
  opinion: string,
  evalSummary: AdrCase['evalSummary'],
  options: ReconcileOpinionOptions = {},
): ReconcileOpinionResult {
  const original = (opinion || '').trim();
  const isEvaluated = (v?: string) => { const s = (v || '').trim(); return Boolean(s) && s !== '미평가'; };
  const pairs = evalSummary.pairEvals || [];
  const hasEvaluated = isEvaluated(evalSummary.who) || isEvaluated(evalSummary.kor) || isEvaluated(evalSummary.naranjo)
    || pairs.some((p) => isEvaluated(p.who) || isEvaluated(p.kor) || isEvaluated(p.naranjo));
  if (!original || !hasEvaluated) return { opinion, warnings: [], conflicts: [] };
  const apply = options.apply === true;
  const warnings: string[] = [];
  const conflicts: OpinionCausalityConflict[] = [];
  const synonymEdits: OpinionTextEdit[] = [];

  if (pairs.length > 1) {
    const mixedWho = new Set(pairWhoGrades(evalSummary)).size > 1;
    const mixedKor = new Set(pairScaleKeys(evalSummary, 'kor')).size > 1;
    const mixedNaranjo = new Set(pairScaleKeys(evalSummary, 'naranjo')).size > 1;
    if (mixedWho || mixedKor || mixedNaranjo) {
      let offset = 0;
      for (const { sentence, separator } of splitSentencesKeepingSeparators(opinion)) {
        if (sentence.trim()) {
          const matched = matchPairForSentence(sentence, pairs);
          if (matched) {
            const pk = `${matched.drug}::${matched.term}`;
            const fields: FieldSpec[] = [
              { field: 'who', expected: matched.who },
              { field: 'kor', expected: matched.kor, items: matched.korItems },
              { field: 'naranjo', expected: matched.naranjo, items: matched.naranjoItems },
            ];
            const plan = collectSlicePlan(
              sentence,
              offset,
              fields,
              apply,
              pk,
              options.allowedTargetSignatures,
              { drug: matched.drug, term: matched.term },
            );
            for (const conflict of plan.conflicts) {
              const warningText = `${matched.drug} — ${matched.term}: ${conflict.reason}`;
              conflicts.push({
                pairKey: pk, term: matched.term, drug: matched.drug, field: conflict.field,
                found: conflict.found, expected: conflict.expected, sentence: conflict.sentence,
                reason: conflict.reason, applied: conflict.applied, autoFixable: conflict.autoFixable,
                warningText, spanStart: conflict.spanStart, spanEnd: conflict.spanEnd, edits: conflict.edits,
              });
              warnings.push(warningText);
            }
            synonymEdits.push(...plan.synonymEdits);
            warnings.push(...plan.notices.map((notice) => `${matched.drug} — ${matched.term}: ${notice}`));
          }
        }
        offset += sentence.length + separator.length;
      }
      if (conflicts.length === 0) {
        warnings.push('쌍별 인과성 등급이 서로 달라 검토의견의 등급 표기를 자동 동기화하지 않았습니다.');
      }
      return { opinion: finalizeAtomicEdits(opinion, conflicts, synonymEdits, apply), warnings: Array.from(new Set(warnings)), conflicts };
    }
  }

  const basePair = pairs.length === 1 ? pairs[0] : undefined;
  const pk = basePair ? `${basePair.drug}::${basePair.term}` : 'case';
  const fields: FieldSpec[] = [
    { field: 'who', expected: evalSummary.who },
    { field: 'kor', expected: evalSummary.kor, items: evalSummary.korItems ?? basePair?.korItems },
    { field: 'naranjo', expected: evalSummary.naranjo, items: evalSummary.naranjoItems ?? basePair?.naranjoItems },
  ];
  const plan = collectSlicePlan(
    opinion,
    0,
    fields,
    apply,
    pk,
    options.allowedTargetSignatures,
    basePair ? { drug: basePair.drug, term: basePair.term } : undefined,
  );
  for (const conflict of plan.conflicts) {
    conflicts.push({
      pairKey: pk, term: basePair?.term || '', drug: basePair?.drug || '', field: conflict.field,
      found: conflict.found, expected: conflict.expected, sentence: conflict.sentence,
      reason: conflict.reason, applied: conflict.applied, autoFixable: conflict.autoFixable,
      warningText: conflict.reason, spanStart: conflict.spanStart, spanEnd: conflict.spanEnd, edits: conflict.edits,
    });
    warnings.push(conflict.reason);
  }
  warnings.push(...plan.notices);
  return { opinion: finalizeAtomicEdits(opinion, conflicts, plan.synonymEdits, apply), warnings: Array.from(new Set(warnings)), conflicts };
}

/** "Possible (가능함)" → "Possible" 처럼 등급 표기를 짧게 줄인다. */
export function shortWhoLabel(whoText: string): string {
  const key = extractWhoKey(whoText);
  return key || (whoText || '미평가').trim();
}
