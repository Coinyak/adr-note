import type { AdrCase, LabelQuotePick, LiteratureItem, LlmConfig } from '../../types/adr';
import { carryReactionQuotes, findWord, isLabelItem, isLiverTox, isSameWord, labelSentences, lineAboveTable, quotableText } from '../../domain/labelQuote';
import { collectPatientNames, collectStructuredPhiTerms, isCloudRecipientNeedingConfirmation } from '../../utils/phiMask';
import { WHOLE_SOURCE_MAX_CHARS } from '../../utils/promptStages';
import type { LiveChatResult, SendChatRequestOptions } from '../usePhiGate';
import { liverToxItems, sameLiverToxScope, validLiverToxMap } from './liverTox';
import { extractJsonFromReply } from './longEmrPipelineSupport';

const SYSTEM_PROMPT = '당신은 의약품 라벨에서 문장을 찾는 보조다. 제공된 지시와 JSON 형식만 따른다.';

const PICK_RULES = `보고된 이상반응이 의약품 라벨에 적혀 있는 문장을 찾는다. 라벨은 한국어나 영어이고, 문장마다 앞에 번호가 있다.
- 말이 달라도 같은 이상반응이면 고른다. 번역어, 다른 표기, 같은 검사 이상이 여기에 해당한다.
- 더 넓은 말만 있거나 더 좁은 다른 병만 있으면 고르지 않는다. 폐렴을 찾는데 감염만 있거나, 두통을 찾는데 편두통만 있는 경우다.
- 이 약에서 나타나지 않았다거나 위약군에서만 나타났다는 문장은 고르지 않는다.
- 표나 목록의 한 줄은 위에 있는 제목이 무엇을 모은 것인지 먼저 읽는다. 위약군이나 다른 약에서 나타난 것을 모은 표나 목록이면 그 안의 줄은 고르지 않는다.
- 이상반응마다 라벨별로 최대 2개 고른다. 이름이 그대로 적힌 문장을 먼저, 그다음에 같은 뜻의 다른 말이 적힌 문장을 고른다. 어느 라벨에도 없으면 빈 배열로 둔다.
JSON 객체 하나만 답한다. 키는 보고된 이상반응 이름 그대로, 값은 "문장번호 단어" 배열이다. 단어는 그 문장에서 이상반응을 가리키는 말만 적힌 그대로 옮긴다. 예: {"두통":["1-12 두통","2-3 headache"],"폐렴":[]}`;

/** 논문은 여러 약과 대조군을 함께 다루므로 이 약의 결과만 고르게 한다. */
const PAPER_RULES = `보고된 이상반응이 논문 초록에 적혀 있는 문장을 찾는다. 문장마다 앞에 번호가 있고, 논문마다 살펴볼 약이 적혀 있다.
- 그 약을 쓴 사람에게 그 이상반응이 나타났다고 적은 문장만 고른다. 연구 목적이나 방법만 적은 문장, 다른 약이나 대조군의 결과만 적은 문장, 나타나지 않았다는 문장은 고르지 않는다.
- 말이 달라도 같은 이상반응이면 고른다. 번역어, 다른 표기, 같은 검사 이상이 여기에 해당한다.
- 더 넓은 말만 있거나 더 좁은 다른 병만 있으면 고르지 않는다. 폐렴을 찾는데 감염만 있거나, 두통을 찾는데 편두통만 있는 경우다.
- 이상반응마다 논문별로 최대 2개 고른다. 어느 논문에도 없으면 빈 배열로 둔다.
JSON 객체 하나만 답한다. 키는 보고된 이상반응 이름 그대로, 값은 "문장번호 단어" 배열이다. 단어는 그 문장에서 이상반응을 가리키는 말만 적힌 그대로 옮긴다. 예: {"두통":["3-4 headache"],"폐렴":[]}`;

const MAX_QUOTES_PER_LABEL = 2;

interface NumberedLabel { drug: string; quote: string; sentences: string[]; paper?: boolean }

const reactionTerms = (caseItem: Pick<AdrCase, 'adrRows'>) => (
  Array.from(new Set(caseItem.adrRows.map((row) => row.term.trim()).filter(Boolean)))
);

/** 아직 고르지 않은 이상반응이 있는 라벨과 논문만 원문별로 한 번씩 모은다. 묻는 말이 다르므로 라벨을 먼저 둔다. */
function labelsToAsk(evidence: readonly LiteratureItem[], terms: readonly string[]): NumberedLabel[] {
  const labels = new Map<string, NumberedLabel>();
  for (const item of evidence) {
    const quote = quotableText(item);
    if (!quote || terms.every((term) => item.reactionQuotes?.[term])) continue;
    labels.set(quote, { drug: item.drug, quote, sentences: labelSentences(quote), paper: !isLabelItem(item) });
  }
  return [...labels.values()].sort((left, right) => Number(left.paper) - Number(right.paper));
}

export interface LabelBatch {
  prompt: string;
  /** 이 묶음에 보낸 문장. 다른 묶음의 번호로 답하면 받지 않는다. */
  sentences: Map<string, { label: number; sentence: string }>;
}

/** 상한까지 라벨을 묶는다. 라벨과 논문은 묻는 말이 달라 섞지 않는다. 한 라벨은 나누지 않는다. 나누면 뒤쪽 줄에서 `위약군에서만` 같은 표 제목이 보이지 않는다. */
export function buildLabelBatches(labels: readonly NumberedLabel[], terms: readonly string[], maxChars = WHOLE_SOURCE_MAX_CHARS): LabelBatch[] {
  const batches: { blocks: string[]; used: number; paper: boolean; sentences: LabelBatch['sentences'] }[] = [];
  labels.forEach((label, index) => {
    const lines = label.sentences.map((sentence, order) => ({ id: `${index + 1}-${order + 1}`, sentence }));
    const paper = Boolean(label.paper);
    const block = [`[${paper ? '논문' : '라벨'} ${index + 1}: ${label.drug}]`, ...lines.flatMap(({ id, sentence }, order) => {
      // 표만 떼어 읽으면 위약군의 표인지 알 수 없으므로 바로 위의 줄을 표에 붙여 보여 준다.
      const above = lineAboveTable(label.sentences, order);
      return above ? [`[표: ${above}]`, `${id} ${sentence}`] : [`${id} ${sentence}`];
    })].join('\n');
    let batch = batches[batches.length - 1];
    if (!batch || batch.paper !== paper || batch.used + block.length > maxChars) {
      batch = batches[batches.push({ blocks: [], used: 0, paper, sentences: new Map() }) - 1];
    }
    batch.blocks.push(block);
    batch.used += block.length;
    lines.forEach(({ id, sentence }) => batch.sentences.set(id, { label: index, sentence }));
  });
  return batches.map(({ blocks, paper, sentences }) => ({
    prompt: `${paper ? PAPER_RULES : PICK_RULES}\n\n[보고된 이상반응]\n${terms.join('\n')}\n\n${blocks.join('\n')}`,
    sentences,
  }));
}

export interface LabelAnswer {
  picks: (LabelQuotePick & { label: number })[];
  /** 번호나 말이 맞지 않는 답이 섞여 있었다. 문장이 남지 않은 라벨을 없다고 볼 수 없다. */
  doubtful: boolean;
  /** 한 칸에 적힌 여러 이상반응을 AI가 나눠 답한 이름의 수. */
  names?: number;
}

/**
 * 이상반응별로 고른 문장을 읽는다. 답한 말이 그 번호의 문장에 실제로 있어야 받는다. 없으면 번호를 잘못 고른 답이다.
 * 빈 배열은 찾아봤지만 없었다는 답이고, 배열이 아니면 답하지 않은 것이다.
 * 한 칸에 `오심, 가려움`처럼 함께 적혀 있으면 AI는 이름을 나눠 답한다. 그 칸에 적힌 이름이면 모두 그 칸의 답으로 받는다.
 */
export function readLabelPicks(reply: string, batch: Pick<LabelBatch, 'sentences'>, terms: readonly string[]): Map<string, LabelAnswer> {
  const parsed = extractJsonFromReply(reply);
  const answers = new Map<string, LabelAnswer>();
  for (const term of terms) {
    const parts = Array.isArray(parsed?.[term]) ? [] : Object.entries(parsed ?? {})
      .flatMap(([name, value]) => Array.isArray(value) && !terms.includes(name) && findWord(term, name) ? [value as unknown[]] : []);
    const values: unknown = parts.length > 0 ? parts.flat() : parsed?.[term];
    if (!Array.isArray(values)) continue;
    const picks = values.flatMap((value) => {
      const match = /^\s*(\d+-\d+)\s+(.+)$/.exec(String(value));
      const found = match && batch.sentences.get(match[1]);
      const at = found && findWord(found.sentence, match[2]);
      return found && at ? [{ ...found, word: found.sentence.slice(at.start, at.end) }] : [];
    });
    const doubtful = picks.length < values.length;
    // 나눠 답한 이름이 칸 전체를 덮는지는 알 수 없으므로, 찾은 문장이 없어도 없다고 저장하지 않는다.
    answers.set(term, parts.length > 0 ? { picks, doubtful: true, names: parts.length } : { picks, doubtful });
  }
  return answers;
}

/** 한 라벨에서 쓸 문장. 이름이 그대로 적힌 문장을 먼저 두고 두 문장까지만 남긴다. 확실하지 않으면 null이다. */
function picksForLabel(answer: LabelAnswer | undefined, label: number, term: string): LabelQuotePick[] | null {
  if (!answer) return null;
  const picks = answer.picks.filter((pick) => pick.label === label)
    .sort((left, right) => Number(isSameWord(right.word, term)) - Number(isSameWord(left.word, term)));
  if (picks.length === 0) return answer.doubtful ? null : [];
  const kept = [...new Set(picks.map(({ sentence }) => sentence))].slice(0, MAX_QUOTES_PER_LABEL * (answer.names ?? 1));
  return picks.filter(({ sentence }) => kept.includes(sentence)).map(({ sentence, word }) => ({ sentence, word }));
}

export interface LabelQuotePickOptions {
  caseItem: AdrCase;
  llmConfig: LlmConfig;
  signal: AbortSignal;
  updateCaseById: (id: string, update: (current: AdrCase) => AdrCase) => void;
  send: (opts: SendChatRequestOptions) => Promise<LiveChatResult | null>;
}

/**
 * 국내 허가사항과 해외 라벨에서 보고한 이상반응이 적힌 문장을 AI가 고르게 한다.
 * 라벨 원문과 이상반응 이름만 보내고, 앱은 번호를 원문 문장으로 바꾸기만 한다.
 * 고른 문장은 근거 표시에만 쓰며 점수·등급·의견을 바꾸지 않는다.
 */
export async function pickLabelQuotes(opts: Omit<LabelQuotePickOptions, 'updateCaseById'>): Promise<LiteratureItem[] | null> {
  const { caseItem, llmConfig, signal } = opts;
  // 전송 전 확인을 켠 사용자에게 확인 창을 한 번 더 띄우지 않는다.
  if (isCloudRecipientNeedingConfirmation(llmConfig, llmConfig.provider, llmConfig.model ?? '')) return null;
  const terms = reactionTerms(caseItem);
  if (terms.length === 0 || labelsToAsk(caseItem.evidence, terms).length === 0) return null;
  // 간독성 자료는 다른 원문을 물을 때 함께 묻는다. 이것만으로 AI를 더 부르지 않는다.
  const evidence = [...caseItem.evidence, ...await liverToxItems(caseItem)];
  if (signal.aborted) return null;
  const labels = labelsToAsk(evidence, terms);
  const answers = new Map<number, ReturnType<typeof readLabelPicks>>();
  for (const batch of buildLabelBatches(labels, terms)) {
    const live = await opts.send({
      actionLabel: '허가사항 문장 찾기',
      caseId: caseItem.id,
      systemPrompt: SYSTEM_PROMPT,
      userPrompt: batch.prompt,
      patientNames: collectPatientNames(caseItem, terms.join('\n')),
      imagesBase64: [],
      structuredMaskTerms: collectStructuredPhiTerms(caseItem),
      signal,
      injectStreamReviewBrief: false,
    }).catch(() => null);
    if (signal.aborted) return null;
    // 앞에서 받은 답은 쓴다. 답을 받지 못한 원문은 다음 리뷰에서 다시 묻는다.
    if (!live?.ok) break;
    const answer = readLabelPicks(live.data.reply, batch, terms);
    for (const { label } of batch.sentences.values()) answers.set(label, answer);
  }
  if (answers.size === 0) return null;
  const answered = evidence.map((item) => {
    const label = labels.findIndex(({ quote }) => quote === quotableText(item));
    if (label < 0) return item;
    // 이미 찾아 둔 이상반응은 새 답으로 바꾸지 않는다.
    const found = terms.filter((term) => !item.reactionQuotes?.[term]).flatMap((term) => {
      const picks = picksForLabel(answers.get(label)?.get(term), label, term);
      return picks ? [[term, picks] as const] : [];
    });
    return found.length > 0 ? { ...item, reactionQuotes: { ...item.reactionQuotes, ...Object.fromEntries(found) } } : item;
  });
  return answered.filter((item, index) => index < caseItem.evidence.length || Object.values(item.reactionQuotes ?? {}).some((picks) => picks.length > 0));
}

/**
 * 재조회로 교체된 근거에 기존 유효 인용을 이어 붙인다.
 * LiverTox 항목은 현재 의심약·원문·이상반응이 모두 일치하고 유효한 인용이 남아 있을 때만 추가 호출 없이 재사용한다.
 */
export async function carryCaseReactionQuotes(
  caseItem: Pick<AdrCase, 'suspectRows' | 'adrRows' | 'evidence'>,
  previous: readonly LiteratureItem[],
): Promise<LiteratureItem[]> {
  const terms = reactionTerms(caseItem);
  if (!previous.some(isLiverTox) && !caseItem.evidence.some(isLiverTox)) {
    return carryReactionQuotes(caseItem.evidence, previous, { terms });
  }
  const validLiverTox = await validLiverToxMap(caseItem);
  return carryReactionQuotes(caseItem.evidence, previous, { terms, validLiverTox });
}

/** 리뷰를 반영한 뒤 뒤에서 돈다. 실패하거나 새 리뷰가 시작되면 조용히 그만둔다. */
export async function fillLabelQuotes(opts: LabelQuotePickOptions): Promise<void> {
  const evidence = await pickLabelQuotes(opts).catch(() => null);
  if (!evidence || opts.signal.aborted) return;
  const validLiverTox = evidence.some(isLiverTox) || opts.caseItem.evidence.some(isLiverTox)
    ? await validLiverToxMap(opts.caseItem)
    : new Map<string, string>();
  if (opts.signal.aborted) return;
  opts.updateCaseById(opts.caseItem.id, (current) => ({
    ...current,
    evidence: carryReactionQuotes(current.evidence, evidence, {
      terms: reactionTerms(current),
      validLiverTox: sameLiverToxScope(current, opts.caseItem) ? validLiverTox : new Map<string, string>(),
    }),
  }));
}
