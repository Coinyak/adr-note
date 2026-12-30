/** A document subject is evidence for reading it. Only a requested operation
 * can authorize executing a workflow. The provider never supplies this grant. */
const fields = ['본문', '상세내용', '검토의견', '의심약', '병용약', '발현일', '경과기록', '투약이력', '처방이력'];
const documents = ['보고서', '문서', '사례', '케이스', '환자', '표'];
const references = ['이', '이번', '해당', '현재', '지금', '본', '올린', '새'];
const locatives = ['에서', '에는', '의', '에적힌', '에쓰인', '에있는', '에나온', '에기록된'];

export function refersToReport(text: string, sources: string[] = []): boolean {
  // Keep word boundaries. A generic patient population or a word ending
  // in a demonstrative is not a pointer to the open document.
  const words = text.trim().split(/[\s.,!?。！？()]+/);
  if (words.some((word, i) => {
    const next = words[i + 1] ?? '';
    if (word.toUpperCase().startsWith('EMR') || fields.some((name) =>
      word.startsWith(name) || (word.length >= 2 && (word + next).startsWith(name)))) return true;
    return documents.some((name) => {
      const prefix = references.find((ref) => word.startsWith(ref + name));
      const target = prefix ? word.slice(prefix.length) : references.includes(word) ? next : '';
      if (target.startsWith(name)) {
        const suffix = target.slice(name.length);
        if (name !== '표' || !suffix || ['에', '의', '가', '를', '는', '도', '만'].some((p) => suffix.startsWith(p))) return true;
      }
      return ['보고서', '문서', '표'].includes(name) && word.startsWith(name) &&
        locatives.some((particle) => (word + next).startsWith(name + particle));
    });
  })) return true;
  // A quoted word may occur by chance in the document. Match an excerpt
  // with a word boundary inside it or a complete source field.
  for (const match of text.matchAll(/["“「]([^"”」\n]+)["”」]/g)) {
    const excerpt = match[1].trim();
    if (excerpt && sources.some((source) =>
      source.trim() === excerpt || (excerpt.includes(' ') && source.includes(excerpt)))) return true;
  }
  return false;
}

const questionAuxiliaries = [
  '주실수있나요', '줄수있나요', '주실수있을까요', '줄수있어', '주실래요', '주시겠어요',
  '줄래요', '줄래',
];
const directiveAuxiliaries = [
  '주십시오', '주고', '주세요', '줘요', '줘', '부탁해', '부탁해요', '부탁합니다', '부탁드립니다', '부탁드려요',
];

function parsePredicate(text: string): { command: string; kind: 'none' | 'question' | 'directive' } {
  const compact = text.replace(/[?？.!。~\s]+$/g, '').replace(/\s+/g, '');
  const qEnding = questionAuxiliaries.find((aux) => compact.endsWith(aux));
  if (qEnding) return { command: compact.slice(0, -qEnding.length), kind: 'question' };
  const dEnding = directiveAuxiliaries.find((aux) => compact.endsWith(aux));
  if (dEnding) return { command: compact.slice(0, -dEnding.length), kind: 'directive' };
  return { command: compact, kind: 'none' };
}

function predicate(text: string): string {
  return parsePredicate(text).command;
}

const operations = [
  '작성', '생성', '반영', '적용', '수정', '교정', '추가', '입력', '첨삭', '검토', '리뷰', '평가', '판정',
];
const imperatives = ['써', '고쳐', '다듬어', '바꿔', '채워', '넣어', '만들어'];
const destinations = ['본문', '보고서', '문서', '상세내용', '검토의견', '표', '초안'];

const sentences = new Intl.Segmenter('ko', { granularity: 'sentence' });

export function requestsDocumentAction(text: string): boolean {
  // Keep punctuation when distinguishing requests from questions. Don't
  // scan the body of a long pasted record for imperatives, but inspect all
  // lines of short everyday multi-line requests.
  const trimmed = text.trim();
  const lines = trimmed.split('\n');
  const isLongPaste = lines.length > 5 || trimmed.length > 400;
  const targets = isLongPaste ? [lines[0], lines[lines.length - 1]] : lines;
  return targets.some((line) => {
    for (const { segment } of sentences.segment(line)) {
      if (isActionSentence(segment.trim())) return true;
    }
    return false;
  });
}

function isActionSentence(last: string): boolean {
  const { command, kind } = parsePredicate(last);
  const endsWithQuestionMark = last.endsWith('?') || last.endsWith('？');
  const hasInquiryCue = isInquiry(last);
  // A bare or polite-question inquiry about how/why/what to edit is never
  // permission to mutate the document, even if the question mark is omitted.
  if (kind === 'none' && (endsWithQuestionMark || hasInquiryCue)) return false;
  if (kind === 'question' && hasInquiryCue) return false;
  if (kind === 'directive' && endsWithQuestionMark && hasInquiryCue) return false;
  const hasDestination = destinations.some((name) => command.includes(name));
  if (operations.some((verb) => command.endsWith(verb + '해') ||
      (hasDestination && command.endsWith(verb)))) return true;
  if (imperatives.some((verb) => command.endsWith(verb))) return true;
  if (['진행해', '실행해', '시작해', '돌려'].some((verb) => command.endsWith(verb))) {
    return operations.some((operation) => command.includes(operation));
  }
  // A summary is a chat answer unless the user supplies a destination.
  if (command.endsWith('요약해') || command.endsWith('정리해')) {
    return destinations.some((name) => ['에', '으로'].some((particle) => {
      const at = command.lastIndexOf(name + particle);
      if (at < 0) return false;
      const rest = command.slice(at + name.length + particle.length);
      return !['서', '적힌', '쓰인', '작성된', '기록된', '있는', '담긴', '나온'].some((word) => rest.startsWith(word));
    }));
  }
  return false;
}

/** A request for information can be a separate task next to a style directive. */
export function requestsAnswer(text: string): boolean {
  const command = predicate(text);
  return ['알려', '보여', '설명해', '답변해', '확인해', '요약해', '정리해', '어때', '어때요'].some(
    (verb) => command.endsWith(verb));
}

// The same inquiry can refer to a lasting convention or a document action.
export function isInquiry(text: string): boolean {
  return text.split(/\s+/).some((word) =>
    ['어떻게', '어떤', '어때', '왜', '무엇', '뭐가', '어디', '언제'].some((cue) => word.startsWith(cue)));
}
