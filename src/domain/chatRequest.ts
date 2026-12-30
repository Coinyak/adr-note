/** A document subject is evidence for reading it. Only a requested operation
 * can authorize executing a workflow. The provider never supplies this grant. */
const fields = ['본문', '상세내용', '검토의견', '의심약', '병용약', '발현일', '경과기록', '투약이력', '처방이력'];
const documents = ['보고서', '문서', '사례', '케이스', '환자', '표'];
const references = ['이', '이번', '해당', '현재', '지금', '본', '올린', '새'];
const locatives = ['에서', '에는', '의', '에적힌', '에쓰인', '에있는', '에나온', '에기록된'];

export function refersToReport(text: string, sources: string[] = []): boolean {
  const compact = text.replace(/\s+/g, '');
  if (compact.toUpperCase().includes('EMR') || fields.some((name) => compact.includes(name))) return true;
  if (documents.some((name) =>
    references.some((ref) => compact.includes(ref + name)) ||
    locatives.some((particle) => compact.includes(name + particle)))) return true;
  // A quoted word may occur by chance in the document. Match an excerpt
  // with a word boundary inside it or a complete source field.
  for (const match of text.matchAll(/["“「]([^"”」\n]+)["”」]/g)) {
    const excerpt = match[1].trim();
    if (excerpt && sources.some((source) =>
      source.trim() === excerpt || (excerpt.includes(' ') && source.includes(excerpt)))) return true;
  }
  return false;
}

const auxiliaries = [
  '주실수있나요', '줄수있나요', '주실수있을까요', '줄수있어', '주실래요', '주시겠어요',
  '주십시오', '주고', '주세요', '줄래요', '줄래', '줘요', '줘', '부탁해', '부탁합니다',
];

function predicate(text: string): string {
  const compact = text.replace(/[?？.!。~\s]+$/g, '').replace(/\s+/g, '');
  const ending = auxiliaries.find((aux) => compact.endsWith(aux));
  return ending ? compact.slice(0, -ending.length) : compact;
}

const operations = [
  '작성', '생성', '반영', '적용', '수정', '교정', '추가', '입력', '첨삭', '검토', '리뷰', '평가', '판정',
];
const imperatives = ['써', '고쳐', '다듬어', '바꿔', '채워', '넣어', '만들어'];
const destinations = ['본문', '보고서', '문서', '상세내용', '검토의견', '표', '초안'];

export function requestsDocumentAction(text: string): boolean {
  const lines = text.trim().split('\n');
  const last = lines[lines.length - 1].trim();
  if (lines.length > 1 && !last.endsWith('?') && !last.endsWith('？') &&
      requestsDocumentAction(lines[0]) && !requestsAnswer(last)) return true;
  const command = predicate(last);
  const hasDestination = destinations.some((name) => command.includes(name));
  if (operations.some((verb) => command.endsWith(verb + '해') ||
      (hasDestination && !last.endsWith('?') && !last.endsWith('？') && command.endsWith(verb)))) return true;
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
