import type { ChatScope } from '../types/adr';

/** A document subject is evidence for reading it. Only a requested operation
 * can authorize executing a workflow. The provider never supplies this grant. */
const fields = ['본문', '상세내용', '검토의견', '의심약', '병용약', '발현일', '경과기록', '투약이력', '처방이력'];
const documents = ['보고서', '문서', '사례', '케이스', '환자', '표'];
const references = ['이', '이번', '해당', '현재', '지금', '본', '올린', '새'];
const locatives = ['에서', '에는', '의', '에적힌', '에쓰인', '에있는', '에나온', '에기록된'];

type WriteTarget = 'document' | 'detail' | 'opinion' | 'table' | 'rules';

export interface ChatWriteScope {
  chatOnly: boolean;
  prohibited: WriteTarget[];
  requested: Array<WriteTarget | 'implicit'>;
  exampleOnly: boolean;
  detailOnly: boolean;
  forbidsDocument: boolean;
  allowsDocumentAction: boolean;
}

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
const standaloneConnectors = new Set(['그리고', '하지만', '그러나', '다만', '대신', '대신에', '아니면']);
const clauseEndingTokens = [
  '말고', '않고', '없이', '지만', '는데', '면서', '으며',
  '하고', '두고', '놔두고', '빼고', '제외하고', '쓰고', '바꾸고', '고치고', '넣고', '주고',
];
const documentNouns = ['보고서', '문서', '원문'];
const sectionTargetStems: Array<{ stem: string; target: Exclude<WriteTarget, 'document'> }> = [
  { stem: '상세내용', target: 'detail' },
  { stem: '검토의견', target: 'opinion' },
  { stem: '이상반응', target: 'table' },
  { stem: '의심약', target: 'table' },
  { stem: '병용약', target: 'table' },
  { stem: '본문', target: 'detail' },
  { stem: '제목', target: 'detail' },
  { stem: '의견', target: 'opinion' },
  { stem: '규칙', target: 'rules' },
  { stem: '지침', target: 'rules' },
  { stem: '설정', target: 'rules' },
];
const tableParticles = ['', '에', '에만', '의', '는', '은', '를', '을', '도', '만', '와', '과', '로', '으로', '가', '이'];
const targetParticles = [
  '', '는', '은', '를', '을', '도', '만', '에', '에만', '에는', '에도', '의', '와', '과', '랑', '이랑',
  '로', '으로', '로서', '으로써', '까지', '조차', '마저', '가', '이', '쪽', '쪽은', '쪽도', '쪽만', '쪽을',
];
const locativeOnlySuffixes = ['에서', '에서만', '에서도', '에서의'];
const chatNouns = ['채팅', '대화'];
const chatParticles = ['에', '에만', '에서', '에서만', '으로', '로', '창에', '창에만', '창에서', '쪽', '쪽에', '쪽에만'];
const sourceModifierStems = ['입력한', '입력된', '적힌', '적은', '쓴', '작성한', '작성된', '보낸', '올린', '올라온', '붙여넣은', '붙여놓은', '있는', '남긴', '나온', '담긴', '말한', '언급한', '들어간', '기재된'];
const answerOnlyTokens = ['답변만', '답변으로만', '대답만', '말로만', '글로만', '설명만'];
const exampleStems = ['예시안', '참고안', '참고용', '예시', '예문', '샘플', '견본'];
const exampleStyleSuffixes = ['처럼', '대로', '같이', '방식으로', '스타일로'];
const exampleStyleFollowStems = ['참고', '바탕', '기반', '기준', '보고', '따라', '맞춰', '대로', '처럼'];
const explicitMutationStems = ['수정', '변경', '편집', '고치', '고쳐', '고칠', '바꾸', '바꿔', '바꿀', '건드리', '건드려', '손대', '덮어쓰', '덮어써', '갱신', '반영', '적용'];
const genericWriteStems = ['쓰', '써', '작성', '추가', '입력', '넣', '만들', '삭제', '지우', '지워', '저장'];
const preserveTokens = ['그대로', '유지', '보존', '놔두', '놔둬', '두세요', '두고', '둬요', '둬'];
const applyVerbs = ['반영', '적용', '넣', '입력', '삽입'];
const withdrawalPrefixes = ['아니', '아뇨', '아니야'];
const withdrawalWords = ['취소', '그만', '됐어', '보류'];
const negationStems = ['말고', '않고', '없이', '금지', '제외', '빼고'];
const shortNegationStems = ['안해', '안하', '안돼', '안될', '안할', '안건드', '안바꾸', '안고치', '안쓰', '안수정'];
const topicParticles = ['는', '은', '도', '만', '를', '을'];
const quotePattern = /"[^"\n]*"|“[^”\n]*”|'[^'\n]*'|‘[^’\n]*’|「[^」\n]*」/g;

function stripQuotes(text: string): string {
  return text.replace(quotePattern, ' ');
}

function inspectableLines(text: string): string[] {
  const trimmed = text.trim();
  if (!trimmed) return [];
  const rawLines = trimmed.split(/\r?\n/);
  const isLongPaste = rawLines.length > 5 || trimmed.length > 400;
  if (isLongPaste) {
    const candidates = [rawLines[0], ...rawLines.slice(-2)];
    const unique: string[] = [];
    for (const line of candidates) {
      const clean = line.trim();
      if (clean && !unique.includes(clean)) unique.push(clean);
    }
    return unique;
  }
  return rawLines.map((line) => line.trim()).filter(Boolean);
}

function normalizeToken(raw: string): string {
  return raw.replace(/^[.,;:!?。！？()[\]{}]+|[.,;:!?。！？()[\]{}~]+$/g, '');
}

function splitClauses(sentence: string): string[] {
  const clauses: string[] = [];
  let current: string[] = [];
  const flush = () => {
    const joined = current.join(' ').trim();
    if (joined) clauses.push(joined);
    current = [];
  };
  for (const part of sentence.split(/[,;]/)) {
    const tokens = part.trim().split(/\s+/).filter(Boolean);
    for (const raw of tokens) {
      const word = normalizeToken(raw);
      if (standaloneConnectors.has(word)) {
        flush();
        continue;
      }
      current.push(raw);
      const isClauseEnd =
        clauseEndingTokens.some((ending) => word.endsWith(ending)) ||
        (word.length >= 2 && word.endsWith('며') && !word.endsWith('라며'));
      if (isClauseEnd) flush();
    }
    flush();
  }
  return clauses;
}

function matchStemWithParticles(word: string, stem: string, particles: readonly string[]): boolean {
  if (!word.startsWith(stem)) return false;
  const suffix = word.slice(stem.length);
  return particles.includes(suffix);
}

function tokenTargets(tokens: string[]): WriteTarget[] {
  const found: WriteTarget[] = [];
  const add = (target: WriteTarget) => {
    if (!found.includes(target)) found.push(target);
  };
  const sectionAt = (index: number): Exclude<WriteTarget, 'document'> | null => {
    const word = tokens[index];
    if (!word) return null;
    const next = tokens[index + 1] ?? '';
    const compound = word + next;
    for (const entry of sectionTargetStems) {
      if (entry.stem.length >= 4 && matchStemWithParticles(compound, entry.stem, targetParticles)) {
        return entry.target;
      }
      if (matchStemWithParticles(word, entry.stem, targetParticles)) {
        return entry.target;
      }
    }
    if (matchStemWithParticles(word, '표', tableParticles)) return 'table';
    return null;
  };
  for (let i = 0; i < tokens.length; i += 1) {
    const word = tokens[i];
    const next = tokens[i + 1] ?? '';
    const section = sectionAt(i);
    if (section) {
      add(section);
      if (word + next === '상세내용' || word === '상세' && next.startsWith('내용')) i += 1;
      else if (word === '검토' && next.startsWith('의견')) i += 1;
      continue;
    }
    const docStem = documentNouns.find((stem) => word.startsWith(stem));
    if (!docStem) continue;
    const suffix = word.slice(docStem.length);
    if (!targetParticles.includes(suffix) || locativeOnlySuffixes.includes(suffix)) continue;
    // Attribute "보고서 본문", "보고서의 검토의견" to the narrower section target.
    if ((suffix === '' || suffix === '의') && sectionAt(i + 1)) continue;
    add('document');
  }
  return found;
}

function hasChatDestination(tokens: string[]): { present: boolean; negated: boolean } {
  const present = tokens.some((word, index) => {
    if (answerOnlyTokens.includes(word)) return true;
    const noun = chatNouns.find((item) => matchStemWithParticles(word, item, chatParticles));
    if (!noun) return false;
    const particle = word.slice(noun.length);
    const next = tokens[index + 1] ?? '';
    // "채팅에 입력한 내용", "대화에서 말한 약물" refer to prior input text, not an output destination.
    if (!particle.includes('만') && sourceModifierStems.some((stem) => next.startsWith(stem))) {
      return false;
    }
    return true;
  });
  if (!present) return { present: false, negated: false };
  return { present: true, negated: hasNegationCue(tokens) };
}

function hasNegationCue(tokens: string[]): boolean {
  const compact = tokens.join('');
  if (negationStems.some((stem) => compact.includes(stem))) return true;
  if (shortNegationStems.some((stem) => compact.includes(stem))) return true;
  if (tokens.includes('안') || tokens.includes('않') || tokens.includes('마') || tokens.includes('마세요') || tokens.includes('말아')) return true;
  return /지(?:는|도|만)?(?:마|말|않)/.test(compact);
}

function hasVerbNegation(tokens: string[], stems: readonly string[]): boolean {
  const compact = tokens.join('');
  for (let i = 0; i < tokens.length; i += 1) {
    const word = tokens[i];
    const stem = stems.find((item) => word.includes(item));
    if (!stem) continue;
    const idx = word.indexOf(stem);
    const tail = word.slice(idx + stem.length);
    const next = tokens[i + 1] ?? '';
    const nextTwo = tokens.slice(i, i + 3).join('');
    if (i > 0 && tokens[i - 1] === '안') return true;
    if (tail === '없이' || next === '없이') return true;
    if (/^(?:하|해|하지|지)?(?:는|도|만)?(?:마|말|않)/.test(tail)) return true;
    if (/^(?:하)?(?:지|지는|지도|지만)$/.test(tail) && /^(?:마|말|않)/.test(next)) return true;
    if (/^(?:말고|않고|금지|제외|빼고)/.test(tail) || /^(?:말고|않고|금지|제외|빼고)/.test(next)) return true;
    if (/^(?:은|는|도|을|를)?(?:금지|제외|없이|말고)/.test(tail)) return true;
    if (/^(?:은|는|도|을|를)$/.test(tail) && (next === '안' || /^(?:하지|지|금지|제외|없이|말고)/.test(next))) return true;
    if (stems.some((s) => nextTwo.includes(s + '안') || nextTwo.includes('안' + s))) return true;
  }
  return stems.some((stem) =>
    compact.includes(stem + '없이') ||
    compact.includes(stem + '금지') ||
    compact.includes(stem + '말고') ||
    compact.includes(stem + '제외') ||
    compact.includes(stem + '하지마') ||
    compact.includes(stem + '하지말') ||
    compact.includes(stem + '하지않') ||
    compact.includes(stem + '안해') ||
    compact.includes(stem + '안하') ||
    compact.includes(stem + '안돼') ||
    compact.includes(stem + '안할'),
  );
}

function hasPreservationPredicate(tokens: string[]): boolean {
  return tokens.some((word) => preserveTokens.some((cue) => word.startsWith(cue)));
}

function hasExampleDeliverable(tokens: string[]): boolean {
  for (let i = 0; i < tokens.length; i += 1) {
    const word = tokens[i];
    const stem = exampleStems.find((item) => word.startsWith(item));
    if (!stem) continue;
    const suffix = word.slice(stem.length);
    if (exampleStyleSuffixes.some((style) => suffix.startsWith(style))) continue;
    const next = tokens[i + 1] ?? '';
    if (exampleStyleFollowStems.some((cue) => next.startsWith(cue))) continue;
    return true;
  }
  return false;
}

function hasApplyToDocumentDestination(tokens: string[], targets: WriteTarget[]): boolean {
  const docTargets = targets.filter((t) => t !== 'rules');
  if (!docTargets.length) return false;
  const hasDestParticle = tokens.some((word) =>
    ['본문', '보고서', '문서', '상세내용', '검토의견', '의견', '제목', '표'].some((name) =>
      matchStemWithParticles(word, name, ['에', '으로', '로']),
    ),
  );
  if (!hasDestParticle) return false;
  const compact = tokens.join('');
  return applyVerbs.some((verb) => compact.includes(verb));
}

function hasNonDocumentTopic(tokens: string[], hasDocTargets: boolean): boolean {
  if (hasDocTargets) return false;
  return tokens.some((word) => {
    const topic = topicParticles.find((p) => word.length > p.length && word.endsWith(p));
    if (!topic) return false;
    const stem = word.slice(0, -topic.length);
    if (withdrawalPrefixes.includes(stem) || stem === '이거' || stem === '그거') return false;
    return true;
  });
}

function isWithdrawalClause(tokens: string[], hadPositiveAction: boolean): boolean {
  if (!tokens.length) return false;
  const compact = tokens.join('');
  const startsWithdrawal = withdrawalPrefixes.includes(tokens[0]);
  if (startsWithdrawal) {
    return (
      withdrawalWords.some((word) => compact.includes(word)) ||
      hasNegationCue(tokens.slice(1))
    );
  }
  if (!hadPositiveAction) return false;
  if (tokens.length <= 2) {
    return withdrawalWords.some((word) => compact.startsWith(word)) ||
      ['하지마', '하지말', '하지마세요', '안해', '안할래'].some((word) => compact.startsWith(word));
  }
  return false;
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

/** Analyzes document mutation targets, prohibitions, and chat/example-only delivery
 * across inspectable clauses. Quoted text is excluded from grants and prohibitions. */
export function analyzeChatWriteScope(text: string): ChatWriteScope {
  const prohibited = new Set<WriteTarget>();
  const requested = new Set<WriteTarget | 'implicit'>();
  let chatOnly = false;
  let exampleOnly = false;
  let hadPositiveAction = false;
  let detailOnly = false;

  for (const line of inspectableLines(text)) {
    const unquoted = stripQuotes(line).trim();
    if (!unquoted) continue;
    for (const { segment } of sentences.segment(unquoted)) {
      const trimmedSentence = segment.trim();
      if (!trimmedSentence) continue;
      for (const clause of splitClauses(trimmedSentence)) {
        const tokens = clause.split(/\s+/).map(normalizeToken).filter(Boolean);
        if (!tokens.length) continue;
        const targets = tokenTargets(tokens);
        const docTargets = targets.filter((target) => target !== 'rules');
        const chatDest = hasChatDestination(tokens);
        if (chatDest.present && !chatDest.negated) {
          chatOnly = true;
          continue;
        }
        const explicitMutationNegated = hasVerbNegation(tokens, explicitMutationStems);
        const genericWriteNegated = hasVerbNegation(tokens, genericWriteStems);
        const preserved = hasPreservationPredicate(tokens);
        if (isWithdrawalClause(tokens, hadPositiveAction)) {
          prohibited.add('document');
          continue;
        }
        if (targets.length > 0 && (explicitMutationNegated || genericWriteNegated || preserved)) {
          for (const target of targets) prohibited.add(target);
          continue;
        }
        if (explicitMutationNegated && !hasNonDocumentTopic(tokens, docTargets.length > 0)) {
          prohibited.add('document');
          continue;
        }
        if (chatDest.present && chatDest.negated) continue;
        const isExample = hasExampleDeliverable(tokens);
        if (isExample && !hasApplyToDocumentDestination(tokens, targets)) {
          exampleOnly = true;
          continue;
        }
        if (isActionSentence(clause)) {
          hadPositiveAction = true;
          if (docTargets.includes('detail') && tokens.some(token =>
            sectionTargetStems.some(entry => entry.target === 'detail' && token === entry.stem + '만')
          )) detailOnly = true;
          if (docTargets.length > 0) {
            for (const target of docTargets) requested.add(target);
          } else {
            requested.add('implicit');
          }
        }
      }
    }
  }

  const analysis: ChatWriteScope = {
    chatOnly,
    prohibited: [...prohibited],
    requested: [...requested],
    exampleOnly,
    detailOnly: detailOnly && requested.size === 1,
    forbidsDocument: false,
    allowsDocumentAction: false,
  };
  analysis.allowsDocumentAction = allowsDocumentMutationForScope(analysis);
  analysis.forbidsDocument = isWriteForbiddenForScope(analysis);
  return analysis;
}

export function allowsDocumentMutationForScope(analysis: ChatWriteScope, scope?: ChatScope): boolean {
  if (scope === 'ask' || analysis.chatOnly || analysis.prohibited.includes('document')) return false;
  if (scope === 'write' && analysis.prohibited.includes('detail')) return false;
  if (scope === 'edit' && analysis.prohibited.includes('detail') && analysis.prohibited.includes('table')) return false;
  if (scope === 'review' && analysis.prohibited.includes('opinion') && analysis.prohibited.includes('table')) return false;
  const permitted = analysis.requested.filter((entry) => {
    if (entry === 'implicit') return true;
    if (analysis.prohibited.includes(entry)) return false;
    if (scope === 'write') return entry === 'document' || entry === 'detail';
    return true;
  });
  return permitted.length > 0;
}

export function isWriteForbiddenForScope(analysis: ChatWriteScope, scope?: ChatScope): boolean {
  if (scope === 'ask' || analysis.chatOnly || analysis.prohibited.includes('document')) return true;
  if (analysis.exampleOnly && !allowsDocumentMutationForScope(analysis, scope)) return true;
  if (scope === 'write' && analysis.prohibited.includes('detail')) return true;
  if (scope === 'edit' && analysis.prohibited.includes('detail') && analysis.prohibited.includes('table')) return true;
  if (scope === 'review' && analysis.prohibited.includes('opinion') && analysis.prohibited.includes('table')) return true;
  return false;
}

export function requestsDocumentAction(text: string, scope?: ChatScope): boolean {
  return allowsDocumentMutationForScope(analyzeChatWriteScope(text), scope);
}

export function isChatOnlyRequest(text: string): boolean {
  return isWriteForbiddenForScope(analyzeChatWriteScope(text));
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
