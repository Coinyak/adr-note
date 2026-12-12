import type { ChatScope, ChatSendOptions } from '../../types/adr';
import {
  hasExplicitEdgeQuestion,
  isChatOnlyRequest,
  isMeddraLookupRequest,
  looksLikeLongClinicalPaste,
} from '../../domain/chatActions';
import { collectMedicalSourceTerms, isMedicalQuestion } from '../../utils/medicalSources';

export interface ChatIntent {
  effectiveScope: ChatScope;
  isAskScope: boolean;
  medicalTerms: ReturnType<typeof collectMedicalSourceTerms>;
  medicalQuestion: boolean;
  refersToCase: boolean;
  explicitChatOnly: boolean;
  forceLongPasteWrite: boolean;
  readOnlyRequest: boolean;
}

export function resolveChatIntent(params: {
  text: string;
  options?: ChatSendOptions;
  chatScope: ChatScope;
  detail: string;
}): ChatIntent {
  const { text, options, chatScope, detail } = params;
  const effectiveScope: ChatScope = options?.choiceId === 'draft' ? 'write' : chatScope;
  const isAskScope = effectiveScope === 'ask';
  const quotesReportExcerpt = /["“”「」][^"“”「」\n]{2,}["“”「」]/.test(text);
  const refersToCurrentReport =
    /(?:이|현재|지금)\s*(?:보고서|문서|사례|본문|검토의견|표)|(?:본문|검토의견|표)에\s*(?:있는|적힌|나온|기록된)|(?:처방|투약)\s*이력/.test(text);
  const refersToCase =
    /EMR|경과기록|이\s*(?:사례|케이스|환자|보고서)/i.test(text) ||
    quotesReportExcerpt ||
    refersToCurrentReport;
  const explicitChatOnly =
    options?.choiceId === 'summary' || options?.choiceId === 'draft' || isChatOnlyRequest(text);
  const forceLongPasteWrite =
    !isAskScope &&
    !explicitChatOnly &&
    !isMeddraLookupRequest(text) &&
    !hasExplicitEdgeQuestion(text) &&
    effectiveScope === 'write' &&
    !detail.trim() &&
    looksLikeLongClinicalPaste(text);
  return {
    effectiveScope,
    isAskScope,
    medicalTerms: collectMedicalSourceTerms(text),
    medicalQuestion: isMedicalQuestion(text),
    refersToCase,
    explicitChatOnly,
    forceLongPasteWrite,
    readOnlyRequest: isAskScope || explicitChatOnly,
  };
}
