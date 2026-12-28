import type { AdrCase, LabelQuotePick, LiteratureItem, LlmConfig } from '../../types/adr';
import { carryReactionQuotes, findWord, isLabelItem, isSameWord, labelSentences } from '../../domain/labelQuote';
import { collectPatientNames, collectStructuredPhiTerms } from '../../utils/phiMask';
import { WHOLE_SOURCE_MAX_CHARS } from '../../utils/promptStages';
import type { LiveChatResult, SendChatRequestOptions } from '../usePhiGate';
import { extractJsonFromReply } from './longEmrPipelineSupport';

const SYSTEM_PROMPT = '당신은 의약품 라벨에서 문장을 찾는 보조다. 제공된 지시와 JSON 형식만 따른다.';

const PICK_RULES = `보고된 이상반응이 의약품 라벨에 적혀 있는 문장을 찾는다. 라벨은 한국어나 영어이고, 문장마다 앞에 번호가 있다.
- 말이 달라도 같은 이상반응이면 고른다. 번역어, 다른 표기, 같은 검사 이상이 여기에 해당한다.
- 더 넓은 말만 있거나 더 좁은 다른 병만 있으면 고르지 않는다. 폐렴을 찾는데 감염만 있거나, 두통을 찾는데 편두통만 있는 경우다.
- 이 약에서 나타나지 않았다거나 위약군에서만 나타났다는 문장은 고르지 않는다.
- 표나 목록의 한 줄은 위에 있는 제목이 무엇을 모은 것인지 먼저 읽는다. 위약군이나 다른 약에서 나타난 것을 모은 표나 목록이면 그 안의 줄은 고르지 않는다.
- 이상반응마다 라벨별로 최대 2개 고른다. 이름이 그대로 적힌 문장을 먼저, 그다음에 같은 뜻의 다른 말이 적힌 문장을 고른다. 어느 라벨에도 없으면 빈 배열로 둔다.
JSON 객체 하나만 답한다. 키는 보고된 이상반응 이름 그대로, 값은 "문장번호 단어" 배열이다. 단어는 그 문장에서 이상반응을 가리키는 말만 적힌 그대로 옮긴다. 예: {"두통":["1-12 두통","2-3 headache"],"폐렴":[]}`;

const MAX_QUOTES_PER_LABEL = 2;

interface NumberedLabel { drug: string; quote: string; sentences: string[] }

const reactionTerms = (caseItem: Pick<AdrCase, 'adrRows'>) => (
  Array.from(new Set(caseItem.adrRows.map((row) => row.term.trim()).filter(Boolean)))
);

/** 아직 고르지 않은 이상반응이 있는 라벨만 원문별로 한 번씩 모은다. */
function labelsToAsk(evidence: readonly LiteratureItem[], terms: readonly string[]): NumberedLabel[] {
  const labels = new Map<string, NumberedLabel>();
  for (const item of evidence) {
    if (!isLabelItem(item) || terms.every((term) => item.reactionQuotes?.[term])) continue;
    labels.set(item.quote, { drug: item.drug, quote: item.quote, sentences: labelSentences(item.quote) });
  }
  return [...labels.values()];
}

export interface LabelBatch {
  prompt: string;
  /** 이 묶음에 보낸 문장. 다른 묶음의 번호로 답하면 받지 않는다. */
  sentences: Map<string, { label: number; sentence: string }>;
}

/** 라벨을 되도록 나누지 않고 묶는다. 한 라벨이 상한보다 길 때만 나누며 문장 번호는 그대로 둔다. */
export function buildLabelBatches(labels: readonly NumberedLabel[], terms: readonly string[], maxChars = WHOLE_SOURCE_MAX_CHARS): LabelBatch[] {
  const batches: { lines: string[]; used: number; sentences: LabelBatch['sentences'] }[] = [];
  const open = () => batches[batches.push({ lines: [], used: 0, sentences: new Map() }) - 1];
  let batch = open();
  labels.forEach((label, index) => {
    const heading = `[라벨 ${index + 1}: ${label.drug}]`;
    const lines = label.sentences.map((sentence, order) => ({ id: `${index + 1}-${order + 1}`, sentence }));
    const sizeOf = (line: typeof lines[number]) => line.id.length + line.sentence.length + 2;
    if (batch.used > 0 && batch.used + lines.reduce((sum, line) => sum + sizeOf(line), 0) > maxChars) batch = open();
    batch.lines.push(heading);
    for (const line of lines) {
      if (batch.used > 0 && batch.used + sizeOf(line) > maxChars) { batch = open(); batch.lines.push(heading); }
      batch.lines.push(`${line.id} ${line.sentence}`);
      batch.used += sizeOf(line);
      batch.sentences.set(line.id, { label: index, sentence: line.sentence });
    }
  });
  return batches.filter(({ sentences }) => sentences.size > 0).map(({ lines, sentences }) => ({
    prompt: `${PICK_RULES}\n\n[보고된 이상반응]\n${terms.join('\n')}\n\n${lines.join('\n')}`,
    sentences,
  }));
}

export interface LabelAnswer {
  picks: (LabelQuotePick & { label: number })[];
  /** 번호나 말이 맞지 않는 답이 섞여 있었다. 문장이 남지 않은 라벨을 없다고 볼 수 없다. */
  doubtful: boolean;
}

/**
 * 이상반응별로 고른 문장을 읽는다. 답한 말이 그 번호의 문장에 실제로 있어야 받는다. 없으면 번호를 잘못 고른 답이다.
 * 빈 배열은 찾아봤지만 없었다는 답이고, 배열이 아니면 답하지 않은 것이다.
 */
export function readLabelPicks(reply: string, batch: Pick<LabelBatch, 'sentences'>, terms: readonly string[]): Map<string, LabelAnswer> {
  const parsed = extractJsonFromReply(reply);
  const answers = new Map<string, LabelAnswer>();
  for (const term of terms) {
    const values = parsed?.[term];
    if (!Array.isArray(values)) continue;
    const picks = values.flatMap((value) => {
      const match = /^\s*(\d+-\d+)\s+(.+)$/.exec(String(value));
      const found = match && batch.sentences.get(match[1]);
      const at = found && findWord(found.sentence, match[2]);
      return found && at ? [{ ...found, word: found.sentence.slice(at.start, at.end) }] : [];
    });
    answers.set(term, { picks, doubtful: picks.length < values.length });
  }
  return answers;
}

/** 한 라벨에서 쓸 문장. 이름이 그대로 적힌 문장을 먼저 두고 두 문장까지만 남긴다. 확실하지 않으면 null이다. */
function picksForLabel(answers: readonly (LabelAnswer | undefined)[], label: number, term: string): LabelQuotePick[] | null {
  const picks = answers.flatMap((answer) => answer?.picks ?? []).filter((pick) => pick.label === label)
    .sort((left, right) => Number(isSameWord(right.word, term)) - Number(isSameWord(left.word, term)));
  if (picks.length === 0) return answers.every((answer) => answer && !answer.doubtful) ? [] : null;
  const kept = [...new Set(picks.map(({ sentence }) => sentence))].slice(0, MAX_QUOTES_PER_LABEL);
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
  if (llmConfig.maskPhiForCloud && llmConfig.confirmPhiBeforeSend && llmConfig.provider !== 'ollamaLocal') return null;
  const terms = reactionTerms(caseItem);
  const labels = terms.length > 0 ? labelsToAsk(caseItem.evidence, terms) : [];
  if (labels.length === 0) return null;
  const answers: ReturnType<typeof readLabelPicks>[] = [];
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
    if (signal.aborted || !live?.ok) return null;
    answers.push(readLabelPicks(live.data.reply, batch, terms));
  }
  return caseItem.evidence.map((item) => {
    const label = isLabelItem(item) ? labels.findIndex(({ quote }) => quote === item.quote) : -1;
    if (label < 0) return item;
    const found = terms.flatMap((term) => {
      const picks = picksForLabel(answers.map((answer) => answer.get(term)), label, term);
      return picks ? [[term, picks] as const] : [];
    });
    return found.length > 0 ? { ...item, reactionQuotes: { ...item.reactionQuotes, ...Object.fromEntries(found) } } : item;
  });
}

/** 리뷰를 반영한 뒤 뒤에서 돈다. 실패하거나 새 리뷰가 시작되면 조용히 그만둔다. */
export async function fillLabelQuotes(opts: LabelQuotePickOptions): Promise<void> {
  const evidence = await pickLabelQuotes(opts).catch(() => null);
  if (!evidence || opts.signal.aborted) return;
  opts.updateCaseById(opts.caseItem.id, (current) => ({ ...current, evidence: carryReactionQuotes(current.evidence, evidence) }));
}
