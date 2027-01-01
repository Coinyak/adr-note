import type { AdrCase, CausalityChecklistItem } from '../types/adr';
import {
  matchPairForSentence,
  resolveSentencePairAttribution,
  shiftParsedMentions,
} from './opinionPairAttribution';
export { matchPairForSentence, resolveSentencePairAttribution };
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

function collectPlanFromParsed(
  fullText: string,
  parsed: ReturnType<typeof parseOpinionScaleMentions>,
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
  const conflicts: Array<FieldConflict & { field: ScaleField; applied: boolean }> = [];
  const synonymEdits: OpinionTextEdit[] = [];
  const notices: string[] = [];
  for (const { field, expected, items } of fields) {
    if ((!expected || expected === '미평가') && !items?.length) continue;
    const outcome = field === 'who'
      ? reconcileWhoText(fullText, expected, parsed.who, targetPair)
      : reconcileScaleText(
        fullText,
        field,
        expected,
        items,
        field === 'kor'
          ? { scores: parsed.kor, gradeOnly: parsed.korGradeOnly }
          : { scores: parsed.naranjo, gradeOnly: parsed.naranjoGradeOnly },
        targetPair,
      );
    if (outcome.conflict) {
      const signature = conflictTargetSignature({
        pairKey,
        field,
        found: outcome.conflict.found,
        expected: outcome.conflict.expected,
        sentence: outcome.conflict.sentence,
        spanStart: outcome.conflict.spanStart,
        spanEnd: outcome.conflict.spanEnd,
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
      const canApply = apply && allowed && outcome.conflict.autoFixable && Boolean(outcome.conflict.edits?.length);
      conflicts.push({ field, ...outcome.conflict, applied: canApply });
    } else {
      const notice = otherValuesInParsed(field, expected, parsed.who, field === 'kor' ? parsed.kor : parsed.naranjo);
      if (notice) notices.push(notice);
      if (outcome.synonymEdit) synonymEdits.push(outcome.synonymEdit);
    }
  }
  return { conflicts, synonymEdits, notices };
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

  if (pairs.length === 0) {
    const fields: FieldSpec[] = [
      { field: 'who', expected: evalSummary.who },
      { field: 'kor', expected: evalSummary.kor, items: evalSummary.korItems },
      { field: 'naranjo', expected: evalSummary.naranjo, items: evalSummary.naranjoItems },
    ];
    const plan = collectPlanFromParsed(opinion, parseOpinionScaleMentions(opinion), fields, apply, 'case', options.allowedTargetSignatures);
    for (const conflict of plan.conflicts) {
      conflicts.push({
        pairKey: 'case', term: '', drug: '', field: conflict.field,
        found: conflict.found, expected: conflict.expected, sentence: conflict.sentence,
        reason: conflict.reason, applied: conflict.applied, autoFixable: conflict.autoFixable,
        warningText: conflict.reason, spanStart: conflict.spanStart, spanEnd: conflict.spanEnd, edits: conflict.edits,
      });
      warnings.push(conflict.reason);
    }
    warnings.push(...plan.notices);
    return { opinion: finalizeAtomicEdits(opinion, conflicts, plan.synonymEdits, apply), warnings: Array.from(new Set(warnings)), conflicts };
  }

  const mixedWho = pairs.length > 1 && new Set(pairWhoGrades(evalSummary)).size > 1;
  const mixedKor = pairs.length > 1 && new Set(pairScaleKeys(evalSummary, 'kor')).size > 1;
  const mixedNaranjo = pairs.length > 1 && new Set(pairScaleKeys(evalSummary, 'naranjo')).size > 1;
  const hasMixed = mixedWho || mixedKor || mixedNaranjo;

  const pushPlan = (
    plan: ReturnType<typeof collectPlanFromParsed>,
    meta: { pairKey: string; term: string; drug: string; warningPrefix: string },
  ) => {
    for (const conflict of plan.conflicts) {
      const warningText = `${meta.warningPrefix}${conflict.reason}`;
      conflicts.push({
        pairKey: meta.pairKey, term: meta.term, drug: meta.drug, field: conflict.field,
        found: conflict.found, expected: conflict.expected, sentence: conflict.sentence,
        reason: conflict.reason, applied: conflict.applied, autoFixable: conflict.autoFixable,
        warningText, spanStart: conflict.spanStart, spanEnd: conflict.spanEnd, edits: conflict.edits,
      });
      warnings.push(warningText);
    }
    synonymEdits.push(...plan.synonymEdits);
    warnings.push(...plan.notices.map((notice) => `${meta.warningPrefix}${notice}`));
  };

  const singleParsed = pairs.length === 1
    ? { who: [] as WhoMention[], kor: [] as ScaleMention[], naranjo: [] as ScaleMention[], korGradeOnly: [] as ReturnType<typeof parseOpinionScaleMentions>['korGradeOnly'], naranjoGradeOnly: [] as ReturnType<typeof parseOpinionScaleMentions>['naranjoGradeOnly'] }
    : null;

  let offset = 0;
  for (const { sentence, separator } of splitSentencesKeepingSeparators(opinion)) {
    if (sentence.trim()) {
      const attr = resolveSentencePairAttribution(sentence, pairs);
      if (attr.kind !== 'other_drug' && attr.kind !== 'ambiguous') {
        const shifted = shiftParsedMentions(parseOpinionScaleMentions(sentence), offset);
        if (singleParsed) {
          singleParsed.who.push(...shifted.who);
          singleParsed.kor.push(...shifted.kor);
          singleParsed.naranjo.push(...shifted.naranjo);
          singleParsed.korGradeOnly.push(...shifted.korGradeOnly);
          singleParsed.naranjoGradeOnly.push(...shifted.naranjoGradeOnly);
        } else if (attr.kind === 'pair') {
          const matched = attr.pair;
          const pk = `${matched.drug}::${matched.term}`;
          const fields: FieldSpec[] = [
            { field: 'who', expected: matched.who },
            { field: 'kor', expected: matched.kor, items: matched.korItems },
            { field: 'naranjo', expected: matched.naranjo, items: matched.naranjoItems },
          ];
          pushPlan(
            collectPlanFromParsed(opinion, shifted, fields, apply, pk, options.allowedTargetSignatures, { drug: matched.drug, term: matched.term }),
            { pairKey: pk, term: matched.term, drug: matched.drug, warningPrefix: `${matched.drug} — ${matched.term}: ` },
          );
        } else if (!hasMixed) {
          const fields: FieldSpec[] = [
            { field: 'who', expected: evalSummary.who },
            { field: 'kor', expected: evalSummary.kor, items: evalSummary.korItems },
            { field: 'naranjo', expected: evalSummary.naranjo, items: evalSummary.naranjoItems },
          ];
          pushPlan(
            collectPlanFromParsed(opinion, shifted, fields, apply, 'case', options.allowedTargetSignatures),
            { pairKey: 'case', term: '', drug: '', warningPrefix: '' },
          );
        }
      }
    }
    offset += sentence.length + separator.length;
  }

  if (singleParsed) {
    const basePair = pairs[0];
    const pk = `${basePair.drug}::${basePair.term}`;
    const fields: FieldSpec[] = [
      { field: 'who', expected: evalSummary.who },
      { field: 'kor', expected: evalSummary.kor, items: evalSummary.korItems ?? basePair.korItems },
      { field: 'naranjo', expected: evalSummary.naranjo, items: evalSummary.naranjoItems ?? basePair.naranjoItems },
    ];
    pushPlan(
      collectPlanFromParsed(opinion, singleParsed, fields, apply, pk, options.allowedTargetSignatures, { drug: basePair.drug, term: basePair.term }),
      { pairKey: pk, term: basePair.term, drug: basePair.drug, warningPrefix: '' },
    );
  }
  if (hasMixed && conflicts.length === 0) {
    warnings.push('쌍별 인과성 등급이 서로 달라 검토의견의 등급 표기를 자동 동기화하지 않았습니다.');
  }
  return { opinion: finalizeAtomicEdits(opinion, conflicts, synonymEdits, apply), warnings: Array.from(new Set(warnings)), conflicts };
}

/** "Possible (가능함)" → "Possible" 처럼 등급 표기를 짧게 줄인다. */
export function shortWhoLabel(whoText: string): string {
  const key = extractWhoKey(whoText);
  return key || (whoText || '미평가').trim();
}
