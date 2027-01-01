/**
 * 등급을 다시 물어 바뀐 뒤, 검토의견에서 명확한 WHO-UMC 등급 표기만 바뀐 문장을 반영한다.
 * 등급 표기와 직후 필요한 조사(으로/로)를 제외한 나머지 본문이 같지 않으면 원문을 보존한다.
 */
import { extractWhoKey, resolveSentencePairAttribution, splitSentencesKeepingSeparators, WHO_KO_LABEL } from '../../domain/evalChecklistOpinion';
import { extractWhoMentions, findAutoReplaceableWhoMention, hasDetachedLineContext } from '../../domain/opinionGradeContext';
import { extractJsonFromReply } from './longEmrPipelineSupport';

export interface ChangedGrade {
  drug: string;
  term: string;
  from: string;
  to: string;
}

const gradeName = (grade: string) => `${grade} (${WHO_KO_LABEL[grade]})`;

const gradesIn = (text: string) => extractWhoMentions(text).flatMap((mention) => {
  if (mention.internalMismatch && mention.enPart && mention.koPart) {
    return [mention.enPart.key, mention.koPart.key];
  }
  return [mention.canonicalKey ?? extractWhoKey(mention.grade)];
});

/** 모든 쌍이 잠금 없이 동일한 출발 등급에서 동일한 도착 등급으로 이동한 경우에만 총괄 이동을 반환한다. */
function resolveUnanimousCaseMove(
  changed: readonly ChangedGrade[],
  pairs: readonly { drug: string; term: string; whoLocked?: boolean }[],
): { from: string; to: string } | null {
  if (pairs.length === 0 || changed.length !== pairs.length) return null;
  let common: { from: string; to: string } | null = null;
  for (const pair of pairs) {
    if (pair.whoLocked) return null;
    const matched = changed.filter((item) => item.drug === pair.drug && item.term === pair.term);
    if (matched.length !== 1) return null;
    const [move] = matched;
    if (!common) common = { from: move.from, to: move.to };
    else if (common.from !== move.from || common.to !== move.to) return null;
  }
  return common;
}

/**
 * 의견에 바뀌기 전 등급이 적혀 있는지. 등급 불일치 안내·응답 적용과 같은 귀속 판독기를 사용한다.
 * 주어 없는 총괄 문장은 범위의 모든 쌍이 동일한 출발→도착 등급으로 이동했을 때만 참으로 본다.
 */
export function namesOldGrade(
  opinion: string,
  changed: readonly ChangedGrade[],
  pairs?: readonly { drug: string; term: string; who?: string; whoLocked?: boolean }[],
): boolean {
  const effectivePairs: ReadonlyArray<{ drug: string; term: string; who?: string; whoLocked?: boolean }> = pairs?.length ? pairs : changed;
  const unanimous = resolveUnanimousCaseMove(changed, effectivePairs);
  for (const { sentence } of splitSentencesKeepingSeparators(opinion)) {
    const trimmed = sentence.trim();
    if (!trimmed) continue;
    const sentGrades = gradesIn(trimmed);
    if (sentGrades.length === 0) continue;
    const attr = resolveSentencePairAttribution(trimmed, effectivePairs);
    if (attr.kind === 'other_drug' || attr.kind === 'ambiguous') continue;
    if (attr.kind === 'pair') {
      const move = changed.find((item) => item.drug === attr.pair.drug && item.term === attr.pair.term);
      if (move && sentGrades.includes(move.from)) return true;
      continue;
    }
    if (unanimous && sentGrades.includes(unanimous.from)) return true;
  }
  return false;
}

const CLOSING_DELIM_PREFIX_RE = /^['"’”)\]]*/;
const PARTICLE_PREFIX_RE = /^(?:으로|로)(?=$|[\s.,;!?])/;

function resolveTailWithOptionalParticle(beforeTail: string, afterTail: string): string | null {
  if (beforeTail === afterTail) return beforeTail;
  const beforeClose = beforeTail.match(CLOSING_DELIM_PREFIX_RE)?.[0] ?? '';
  const afterClose = afterTail.match(CLOSING_DELIM_PREFIX_RE)?.[0] ?? '';
  if (beforeClose !== afterClose) return null;
  const beforeRest = beforeTail.slice(beforeClose.length);
  const afterRest = afterTail.slice(afterClose.length);
  const beforeParticle = beforeRest.match(PARTICLE_PREFIX_RE)?.[0];
  const afterParticle = afterRest.match(PARTICLE_PREFIX_RE)?.[0];
  if (!beforeParticle || !afterParticle) return null;
  const beforeRemainder = beforeRest.slice(beforeParticle.length);
  const afterRemainder = afterRest.slice(afterParticle.length);
  if (beforeRemainder !== afterRemainder) return null;
  return `${beforeClose}${afterParticle}${beforeRemainder}`;
}

/**
 * 바뀐 쌍의 WHO-UMC 등급 표기(및 직후 조사 으로/로)만 교체된 단일 문장인지 원문 그대로 비교해,
 * 안전할 때만 원문 문장에 검증된 등급 표기 구간과 필요한 조사만 끼워 넣은 문자열을 돌려준다.
 * NFKC 전체 정규화를 하지 않으므로 위첨자·아래첨자·단위 기호·특수문자·공백 변경을 구조적으로 차단한다.
 */
function buildSafeGradeOnlyReplacement(
  before: string,
  after: string,
  changed: readonly ChangedGrade[],
  pairs: readonly { drug: string; term: string; whoLocked?: boolean }[],
): string | null {
  const beforeTrimmed = before.trim();
  const afterTrimmed = after.trim();
  if (splitSentencesKeepingSeparators(beforeTrimmed).length !== 1) return null;
  if (splitSentencesKeepingSeparators(afterTrimmed).length !== 1) return null;
  const beforeAttr = resolveSentencePairAttribution(beforeTrimmed, pairs);
  if (beforeAttr.kind === 'other_drug' || beforeAttr.kind === 'ambiguous') return null;
  const named = beforeAttr.kind === 'pair' ? beforeAttr.pair : null;
  const move = named
    ? changed.find((item) => item.drug === named.drug && item.term === named.term) ?? null
    : resolveUnanimousCaseMove(changed, pairs);
  if (!move) return null;
  const afterAttr = resolveSentencePairAttribution(afterTrimmed, pairs);
  if (afterAttr.kind !== beforeAttr.kind) return null;
  if (afterAttr.kind === 'pair' && named && (afterAttr.pair.drug !== named.drug || afterAttr.pair.term !== named.term)) {
    return null;
  }
  const targetPair = named ? { drug: named.drug, term: named.term } : undefined;
  const beforeMatch = findAutoReplaceableWhoMention(beforeTrimmed, targetPair);
  const afterMatch = findAutoReplaceableWhoMention(afterTrimmed, targetPair);
  if (!beforeMatch || !afterMatch) return null;
  if (beforeMatch.key !== move.from || afterMatch.key !== move.to) return null;
  const next = gradesIn(afterTrimmed);
  if (next.length !== 1 || next[0] !== move.to) return null;
  if (beforeTrimmed.slice(0, beforeMatch.spanStart) !== afterTrimmed.slice(0, afterMatch.spanStart)) return null;
  const safeTail = resolveTailWithOptionalParticle(
    beforeTrimmed.slice(beforeMatch.spanEnd),
    afterTrimmed.slice(afterMatch.spanEnd),
  );
  if (safeTail === null) return null;
  const afterGradeText = afterTrimmed.slice(afterMatch.spanStart, afterMatch.spanEnd);
  return `${beforeTrimmed.slice(0, beforeMatch.spanStart)}${afterGradeText}${safeTail}`;
}

export function buildOpinionFixPrompt(input: {
  opinion: string;
  changed: readonly ChangedGrade[];
  onlyPair: boolean;
  /** 등급을 다시 물었을 때 받은 답. */
  reason: string;
}): string {
  const changes = input.onlyPair
    ? `같은 기록을 다시 평가해 WHO-UMC 등급이 ${gradeName(input.changed[0].from)}에서 ${gradeName(input.changed[0].to)}(으)로 바뀌었다. 다시 평가한 근거:`
    : `같은 기록을 다시 평가해 아래 쌍의 WHO-UMC 등급이 바뀌었다.\n${input.changed
      .map((item) => `약: ${item.drug} / 이상반응: ${item.term}: ${gradeName(item.from)}에서 ${gradeName(item.to)}`)
      .join('\n')}\n위의 쌍만 바뀌었다. 다시 평가한 근거:`;
  return [
    `검토의견:\n"""${input.opinion}"""`,
    changes,
    input.reason.slice(0, 1500),
    '검토의견에서 WHO-UMC 등급이나 그 등급을 고른 이유를 말한 문장만 새 등급에 맞게 고친다. 다른 문장, 날짜, 수치, 약 이름, 한국형·Naranjo 점수는 건드리지 않는다. before에는 검토의견의 문장을 글자 그대로 옮긴다. 고칠 문장이 없으면 빈 목록을 준다.',
    'JSON만 답한다: {"sentences":[{"before":"원래 문장","after":"고친 문장"}]}',
  ].join('\n');
}

interface OpinionFixScope {
  changed: readonly ChangedGrade[];
  /** 보고서의 모든 쌍. */
  pairs: readonly { drug: string; term: string; whoLocked?: boolean }[];
}

export interface OpinionFixReport {
  opinion: string;
  appliedCount: number;
  rejectedCount: number;
  skippedReasonOnly: boolean;
}

/** 의견에 한 번만 나오는 완전한 WHO-UMC 등급 문장에서 등급 표기(및 조사 으로/로)만 바꾼 제안만 적용한다. */
export function applyOpinionSentencesWithReport(
  opinion: string,
  sentences: readonly { before?: unknown; after?: unknown }[],
  { changed, pairs }: OpinionFixScope,
): OpinionFixReport {
  let text = opinion;
  let appliedCount = 0;
  let rejectedCount = 0;
  let skippedReasonOnly = false;
  for (const item of sentences) {
    const before = typeof item?.before === 'string' ? item.before : '';
    const after = typeof item?.after === 'string' ? item.after : '';
    const beforeTrimmed = before.trim();
    const afterTrimmed = after.trim();
    if (!beforeTrimmed || !afterTrimmed) {
      rejectedCount += 1;
      continue;
    }
    const segments = splitSentencesKeepingSeparators(text);
    const matchingIndexes = segments
      .map((segment, index) => (segment.sentence.trim() === beforeTrimmed ? index : -1))
      .filter((index) => index >= 0);
    if (matchingIndexes.length !== 1) {
      rejectedCount += 1;
      if (gradesIn(beforeTrimmed).length === 0) skippedReasonOnly = true;
      continue;
    }
    const targetIndex = matchingIndexes[0];
    let segmentStart = 0;
    for (let i = 0; i < targetIndex; i += 1) {
      segmentStart += segments[i].sentence.length + segments[i].separator.length;
    }
    const rawSegment = segments[targetIndex].sentence;
    const matchedFullSentence = rawSegment.trim();
    if (hasDetachedLineContext(text, segmentStart)) {
      rejectedCount += 1;
      if (gradesIn(matchedFullSentence).length === 0) skippedReasonOnly = true;
      continue;
    }
    const replaced = buildSafeGradeOnlyReplacement(matchedFullSentence, afterTrimmed, changed, pairs);
    if (replaced !== null) {
      const bounds = rawSegment.match(/^(\s*)([\s\S]*?)(\s*)$/);
      const leading = bounds?.[1] ?? '';
      const trailing = bounds?.[3] ?? '';
      segments[targetIndex] = { ...segments[targetIndex], sentence: `${leading}${replaced}${trailing}` };
      text = segments.map((segment) => `${segment.sentence}${segment.separator}`).join('');
      appliedCount += 1;
    } else {
      rejectedCount += 1;
      if (gradesIn(matchedFullSentence).length === 0) skippedReasonOnly = true;
    }
  }
  return { opinion: text, appliedCount, rejectedCount, skippedReasonOnly };
}

export function correctOpinionWithReport(opinion: string, reply: string, scope: OpinionFixScope): OpinionFixReport {
  const sentences = extractJsonFromReply<{ sentences?: unknown }>(reply)?.sentences;
  return Array.isArray(sentences)
    ? applyOpinionSentencesWithReport(opinion, sentences, scope)
    : { opinion, appliedCount: 0, rejectedCount: 0, skippedReasonOnly: false };
}
