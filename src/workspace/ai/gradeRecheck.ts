/**
 * AI 답이 WHO-UMC 등급에서 스스로 어긋나면 그 등급만 한 번 더 묻고, 더 높지 않은 답만 받는다.
 * 등급이 바뀌면 검토의견의 등급 문장도 AI가 한 번 고친다(`gradeRecheckOpinion.ts`).
 * 평가자에게 새 안내를 내지 않으며, 읽지 못한 답·실패·취소는 첫 답을 그대로 둔다.
 */
import { isSinglePairCase, WHO_UMC_CRITERIA_RULE } from '../../domain/causalityScoring';
import { gradeRecheckSignals } from '../../domain/gradeRecheckSignals';
import { extractExplicitOpinionWhoKey, koreanWhoKey } from '../../domain/opinionGradeContext';
import { extractWhoKey } from '../../domain/evalChecklistOpinion';
import { deriveRechallengeRecurred } from '../../domain/temporalFacts';
import type { AdrCase, CausalityChecklistItem } from '../../types/adr';
import { isPlaceholderText } from '../../utils/casePlaceholder';
import { reasoningEffortNote } from '../../utils/chatPrompt';
import { extractJsonFromReply } from './longEmrPipelineSupport';
import { stageReasoningEffort } from '../../utils/stageEffort';
import { resolveScopedAnswerOverrides } from '../clarificationApply';
import { normalizePairPart, resolveUniqueDrugMatch } from '../pairEvaluation';
import type { PreparedChatSession } from '../usePhiGate';
import { buildOpinionFixPrompt, correctOpinionWithReport, namesOldGrade, type ChangedGrade } from './gradeRecheckOpinion';
import { resolveSinglePairAiWho } from './stepCVerification';
import type { ReviewAiCallOptions } from './reviewAiCall';

export const GRADE_RECHECK_PROGRESS = '등급 근거를 AI에 한 번 더 확인하는 중';
export const OPINION_FIX_PROGRESS = '바뀐 등급에 맞춰 AI가 검토의견 문장을 고치는 중';
const SYSTEM_PROMPT = '당신은 ADR Note의 임상약물감시 리뷰 보조다. 제공된 지시와 JSON 형식만 따른다.';

export type GradeAsk = (prompt: string, kind?: 'grade' | 'opinion') => Promise<string | null>;

/**
 * 리뷰 한 번에 등급 질문과 의견 고치기를 각각 많아야 한 번 보내는 함수를 만든다. 첫 요청의 승인 세션이 없으면 보내지 않는다.
 * 새 전송 확인이 필요한 수신처로는 보내지 않는다(`approvedOnly`).
 */
export function createGradeAsk(
  opts: Pick<ReviewAiCallOptions, 'signal' | 'llmConfig' | 'reportProgress'>,
): (session: PreparedChatSession | null | undefined) => GradeAsk | undefined {
  const used = new Set<string>();
  return (session) => session
    ? async (prompt, kind = 'grade') => {
        if (used.has(kind) || opts.signal.aborted) return null;
        used.add(kind);
        opts.reportProgress(kind === 'grade' ? GRADE_RECHECK_PROGRESS : OPINION_FIX_PROGRESS);
        try {
          const result = await session.send({
            systemPrompt: SYSTEM_PROMPT,
            userPrompt: prompt,
            reasoningEffort: stageReasoningEffort(opts.llmConfig.reasoningEffort, 'review'),
            injectStreamReviewBrief: false,
            effortHint: reasoningEffortNote(opts.llmConfig.reasoningEffort),
            approvedOnly: true,
          });
          return result.ok && !opts.signal.aborted ? result.data.reply : null;
        } catch {
          return null;
        }
      }
    : undefined;
}

export interface RecheckPair {
  term: string;
  drug: string;
  who?: string;
  korItems?: CausalityChecklistItem[];
  naranjoItems?: CausalityChecklistItem[];
  /** 다시 묻기 전에 AI가 처음 답한 등급. 등급이 바뀐 쌍에만 남는다. */
  aiFirstWho?: string;
}

interface Rows {
  adrRows: AdrCase['adrRows'];
  suspectRows: AdrCase['suspectRows'];
  concomRows: AdrCase['concomRows'];
}

export interface RecheckTarget {
  index: number;
  pair: RecheckPair;
  /** 다시 묻는 대상이 되는 첫 등급. */
  grade: string;
}

const RANK: Record<string, number> = { Certain: 4, Probable: 3, Possible: 2, Conditional: 2, Unlikely: 1, Unassessable: 1 };
const rankOf = (grade: string | null | undefined) => (grade ? RANK[grade] ?? 0 : 0);
const higherOf = (a: string | null, b: string | null) => (rankOf(a) >= rankOf(b) ? a : b);

const realRows = (rows: Rows) => ({
  adrs: rows.adrRows.filter((row) => !isPlaceholderText(row.term)),
  suspects: rows.suspectRows.filter((row) => !isPlaceholderText(row.drug)),
});

/** 다시 물어야 할 쌍. 평가자가 정했거나 답한 것은 고르지 않는다. */
export function gradeRecheckTargets(input: {
  pairs: readonly RecheckPair[];
  who?: string;
  opinion: string;
  rows: Rows;
  evaluator: AdrCase;
}): RecheckTarget[] {
  const { pairs, rows, evaluator } = input;
  const { adrs, suspects } = realRows(rows);
  const single = pairs.length === 1 && isSinglePairCase({ adrRows: rows.adrRows, suspectRows: rows.suspectRows, pairEvals: pairs });
  const caseGrade = single
    ? extractWhoKey(resolveSinglePairAiWho(input.who, pairs) ?? '') ?? extractExplicitOpinionWhoKey(input.opinion)
    : null;
  return pairs.flatMap((pair, index) => {
    const grade = higherOf(extractWhoKey(pair.who ?? ''), caseGrade);
    if (!grade) return [];
    const matched = resolveUniqueDrugMatch(suspects, pair.drug, (row) => row.drug);
    const owned = matched.length ? matched : single && suspects.length === 1 ? suspects : [];
    const adr = adrs.find((row) => normalizePairPart(row.term) === normalizePairPart(pair.term));
    const prevCandidates = (evaluator.evalSummary.pairEvals ?? []).filter((old) =>
      normalizePairPart(old.term) === normalizePairPart(pair.term));
    const matchedPrev = resolveUniqueDrugMatch(prevCandidates, pair.drug, (old) => old.drug);
    const previous = matchedPrev.length === 1 ? matchedPrev[0] : undefined;
    const overrides = resolveScopedAnswerOverrides(
      { ...evaluator, ...rows },
      owned[0]?.drug ?? pair.drug,
      adr?.term ?? pair.term,
    );
    const answered = (value: string) => value === 'yes' || value === 'no';
    const locked = (kind: 'korItems' | 'naranjoItems') => [
      ...(previous?.[kind] ?? []),
      ...(single ? evaluator.evalSummary[kind] ?? [] : []),
    ].filter((item) => item.locked);
    const signals = gradeRecheckSignals({
      grade,
      korItems: pair.korItems,
      naranjoItems: pair.naranjoItems,
      actions: owned.length ? owned.map((row) => row.action) : undefined,
      lockedKorItems: locked('korItems'),
      lockedNaranjoItems: locked('naranjoItems'),
      answered: {
        dechallenge: answered(overrides.dechallenge),
        doseReductionOnly: !answered(overrides.discontinuation ?? 'none') && answered(overrides.doseReduction ?? 'none'),
        rechallenge: answered(overrides.rechallenge),
        alternativeCause: typeof overrides.alternativeCause === 'object',
      },
      rechallengeRecurred: overrides.rechallenge === 'yes'
        || owned.some((row) => deriveRechallengeRecurred(row.rechallenge ?? '') === true),
      whoLocked: previous?.whoLocked,
    });
    return signals.length ? [{ index, pair, grade }] : [];
  });
}

const itemLines = (items: readonly CausalityChecklistItem[] | undefined) => (items ?? [])
  .filter((item) => !item.unanswered)
  .map((item) => `  ${item.label}: ${item.score}점 ${item.note}`)
  .join('\n');

const answerBlock = (target: RecheckTarget) =>
  `한국형 문항\n${itemLines(target.pair.korItems)}\nNaranjo 문항\n${itemLines(target.pair.naranjoItems)}\nWHO-UMC: ${target.grade}`;

const GRADES = 'Certain|Probable|Possible|Unlikely|Conditional|Unassessable';

/**
 * 사건표의 인용이 있는 원문 단락만 원문 순서대로 글자 그대로 모은다. 긴 기록을 통째로 보여 주면
 * 중단 기록이 없다고 읽고도 `Probable`을 고르는 답이 많았다. 맞는 단락이 없으면 빈 글이다.
 */
export function citedParagraphs(spans: readonly { rawExcerpt: string }[], timeline: readonly { quote: string }[]): string {
  const text = spans.map((span) => span.rawExcerpt).join('');
  const found: Array<[number, number]> = [];
  for (const { quote } of timeline) {
    for (let at = quote ? text.indexOf(quote) : -1; at >= 0; at = text.indexOf(quote, at + 1)) found.push([at, at + quote.length]);
  }
  let start = 0;
  return spans.filter((span) => {
    const from = start;
    start += span.rawExcerpt.length;
    return found.some(([a, b]) => a < start && b > from);
  }).map((span) => span.rawExcerpt).join('').trim();
}

/** 쌍이 하나뿐인 보고서는 쌍 이름 없이 등급 하나를 묻고, 그 밖에는 쌍마다 약과 이상반응을 붙인다. */
export function buildGradeRecheckPrompt(input: {
  source: string;
  /** 긴 기록에서 사건표가 인용한 단락. 있으면 원문 대신 보낸다. */
  cited?: string;
  targets: readonly RecheckTarget[];
  onlyPair: boolean;
}): string {
  const { source, targets, onlyPair } = input;
  const answers = onlyPair
    ? answerBlock(targets[0])
    : targets.map((target) => `약: ${target.pair.drug} / 이상반응: ${target.pair.term}\n${answerBlock(target)}`).join('\n\n');
  const ask = `${onlyPair ? 'WHO-UMC 등급 하나만 다시 본다.' : 'WHO-UMC 등급만 위의 약–이상반응 쌍마다 다시 본다.'} 정의의 조건을 하나씩 기록과 맞춰 보고, 모든 조건을 채우는 등급을 고른다. 앞의 등급이 맞으면 그대로 둔다. 한국형·Naranjo 총점은 근거로 쓰지 않는다.`;
  const format = onlyPair
    ? `{"check":"조건별로 기록에 있는 사실을 한 줄씩","who":"${GRADES}"}`
    : `{"pairs":[{"drug":"위에 적은 약","reaction":"위에 적은 이상반응","check":"조건별로 기록에 있는 사실을 한 줄씩","who":"${GRADES}"}]}`;
  return [
    input.cited ? `의무기록에서 관련된 단락:\n"""${input.cited}"""` : `의무기록:\n"""${source}"""`,
    WHO_UMC_CRITERIA_RULE,
    `앞에서 같은 기록을 평가한 답:\n${answers}`,
    `${ask}\nJSON만 답한다: ${format}`,
  ].join('\n');
}

/** `Possible`이나 `Possible (가능함)`처럼 등급 하나만 적은 값만 읽는다. 다른 말이 붙은 답(`Not Possible`, 보기를 옮긴 답)은 읽지 않는다. */
function readGrade(value: unknown): string | null {
  const [, word, name] = (typeof value === 'string' ? value.trim() : '').match(new RegExp(`^(${GRADES})(?:\\s*\\(([^()]*)\\))?$`, 'i')) ?? [];
  const grade = word ? extractWhoKey(word) : null;
  return grade && (name === undefined || koreanWhoKey(name) === grade) ? grade : null;
}

export function parseGradeRecheckReply(reply: string, targets: readonly RecheckTarget[], onlyPair: boolean): Map<number, string> {
  const grades = new Map<number, string>();
  const parsed = extractJsonFromReply<Record<string, unknown>>(reply);
  if (!parsed) return grades;
  if (onlyPair) {
    const grade = readGrade(parsed.who);
    if (grade) grades.set(targets[0].index, grade);
    return grades;
  }
  const text = (value: unknown) => (typeof value === 'string' ? value : '');
  const disputed = new Set<number>();
  for (const entry of Array.isArray(parsed.pairs) ? parsed.pairs : []) {
    const record = (entry ?? {}) as Record<string, unknown>;
    const term = normalizePairPart(text(record.reaction ?? record.term));
    const drug = text(record.drug);
    const sameTerm = targets.filter((target) => normalizePairPart(target.pair.term) === term);
    const matched = resolveUniqueDrugMatch(sameTerm, drug, (target) => target.pair.drug);
    const grade = readGrade(record.who);
    if (!grade || matched.length !== 1) continue;
    const { index } = matched[0];
    if ((grades.get(index) ?? grade) !== grade) disputed.add(index);
    grades.set(index, grade);
  }
  // 같은 쌍에 서로 다른 등급을 답했으면 어느 쪽도 받지 않는다.
  disputed.forEach((index) => grades.delete(index));
  return grades;
}

export type GradeRecheckEventKind =
  | 'kept_existing_opinion_on_grade_change'
  | 'opinion_fix_incomplete'
  | 'reason_check_after_grade_change';

export interface GradeRecheckEvent {
  kind: GradeRecheckEventKind;
  changed: ChangedGrade[];
  message: string;
}

export interface GradeRecheckResult<P> {
  pairs: P[];
  who?: string;
  opinion: string;
  opinionWarnings?: string[];
  opinionEvents?: GradeRecheckEvent[];
}

/** 신호가 있는 쌍의 등급을 한 번의 요청으로 묻고, 바뀌면 의견 문장을 한 번 고친다. 바뀐 것이 없으면 받은 값을 그대로 돌려준다. */
export async function recheckGrades<P extends RecheckPair>(input: {
  source: string;
  cited?: string;
  pairs: readonly P[];
  who?: string;
  opinion: string;
  rows: Rows;
  evaluator: AdrCase;
  ask?: GradeAsk;
}): Promise<GradeRecheckResult<P>> {
  const unchanged = { pairs: [...input.pairs], who: input.who, opinion: input.opinion };
  if (!input.ask || !input.source.trim()) return unchanged;
  const targets = gradeRecheckTargets(input);
  if (targets.length === 0) return unchanged;
  const { adrs, suspects } = realRows(input.rows);
  // 쌍 이름 없이 묻는 것은 물을 쌍이 하나뿐일 때만이다.
  const onlyPair = input.pairs.length === 1 && adrs.length <= 1 && suspects.length <= 1;
  const reply = await input.ask(buildGradeRecheckPrompt({ source: input.source, cited: input.cited, targets, onlyPair }));
  if (!reply) return unchanged;
  const answer = parseGradeRecheckReply(reply, targets, onlyPair);

  const pairs = [...input.pairs];
  const lowered: ChangedGrade[] = [];
  for (const target of targets) {
    const next = answer.get(target.index);
    const own = extractWhoKey(target.pair.who ?? '');
    const first = own ?? target.grade;
    if (!next || (next !== first && rankOf(next) >= rankOf(first))) continue;
    // 사례 등급만 높았던 답은 쌍 등급이 같아도 그 사례 등급을 내린다.
    if (rankOf(next) < rankOf(target.grade)) lowered.push({ drug: target.pair.drug, term: target.pair.term, from: target.grade, to: next });
    if (next !== first) pairs[target.index] = { ...pairs[target.index], who: next, aiFirstWho: first };
  }
  let who = input.who;
  const top = extractWhoKey(input.who ?? '');
  if (top && lowered.some((item) => item.from === top)) {
    const remaining = pairs.map((pair) => extractWhoKey(pair.who ?? '')).reduce(higherOf, null);
    // 사례 등급은 내리기만 한다. 다른 쌍이 더 높아도 AI가 말한 사례 등급을 올리지 않는다.
    who = onlyPair ? lowered[0].to : remaining && rankOf(remaining) < rankOf(top) ? remaining : input.who;
  }
  let opinion = input.opinion;
  const opinionEvents: GradeRecheckEvent[] = [];
  const changedLabel = lowered.map((item) => `${item.drug} — ${item.term}: ${item.from} → ${item.to}`).join(', ');
  const recheckOpinionPairs = pairs.map((pair) => {
    const prevCandidates = (input.evaluator.evalSummary.pairEvals ?? []).filter((old) =>
      normalizePairPart(old.term) === normalizePairPart(pair.term));
    const matchedPrev = resolveUniqueDrugMatch(prevCandidates, pair.drug, (old) => old.drug);
    const previous = matchedPrev.length === 1 ? matchedPrev[0] : undefined;
    return previous?.whoLocked ? { ...pair, whoLocked: true } : pair;
  });
  // 옛 등급이 적혀 있지 않으면 표와 어긋나는 것이 없으므로 요청하지 않는다.
  if (lowered.length > 0) {
    if (!opinion.trim()) {
      if (input.evaluator.opinion.trim()) {
        opinionEvents.push({
          kind: 'kept_existing_opinion_on_grade_change',
          changed: lowered,
          message: `등급이 변경되었습니다(${changedLabel}). 새 AI 응답에 검토의견이 빠져 기존 검토의견을 유지했으니 결론과 이유 문장을 확인하세요.`,
        });
      }
    } else if (namesOldGrade(opinion, lowered, recheckOpinionPairs)) {
      const fix = await input.ask(buildOpinionFixPrompt({ opinion, changed: lowered, onlyPair, reason: reply }), 'opinion');
      const report = fix ? correctOpinionWithReport(opinion, fix, { changed: lowered, pairs: recheckOpinionPairs }) : null;
      if (report) opinion = report.opinion;
      if (!fix || namesOldGrade(opinion, lowered, recheckOpinionPairs) || (report?.rejectedCount ?? 0) > 0) {
        const reasonNote = report?.skippedReasonOnly
          ? '일부 이유 문장은 자동 치환하지 않았습니다.'
          : '자동 수정이 완료되지 않았거나 일부 문장이 보존되었습니다.';
        opinionEvents.push({
          kind: 'opinion_fix_incomplete',
          changed: lowered,
          message: `등급이 변경되었습니다(${changedLabel}). ${reasonNote} 검토의견의 결론과 이유 문장을 확인하세요.`,
        });
      }
    } else {
      opinionEvents.push({
        kind: 'reason_check_after_grade_change',
        changed: lowered,
        message: `등급이 변경되었습니다(${changedLabel}). 검토의견의 이유 문장이 새 등급과 일치하는지 확인하세요.`,
      });
    }
  }
  const opinionWarnings = opinionEvents.map((event) => event.message);
  return {
    pairs,
    who,
    opinion,
    ...(opinionWarnings.length > 0 ? { opinionWarnings } : {}),
    ...(opinionEvents.length > 0 ? { opinionEvents } : {}),
  };
}
