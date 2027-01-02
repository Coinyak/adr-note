import { extractMeddraCodes, isMeddraRecheckRequest } from '../../domain/meddraChatBoundary';
import { searchMeddraSafe } from '../../services/tauri/meddra';
import { compactMeddraKey } from '../meddraLexical';
import type { AdrCase, ChatMessage } from '../../types/adr';
import type { LocalChatAction } from '../../domain/chatActions';
import type { MeddraFollowUp } from '../../domain/chatActions';
import { collectPatientNames, collectStructuredPhiTerms } from '../../utils/phiMask';
import type { LlmAttemptInfo } from '../../services/tauri/ai';
import type { LiveChatResult, SendChatRequestOptions } from '../usePhiGate';
import {
  buildMeddraAiExpansionPrompt,
  type MeddraSearcher,
  parseMeddraAiExpansion,
  resolveLocalMeddraChat,
} from '../meddraLookup';
import {
  parseMeddraInterpretation,
  resolveContextualMeddraChat,
} from '../meddraContextLookup';
import { ambiguousListEntries, classifyMeddraChatInput, extractMeddraTermsIgnoringLookupClauses } from '../../domain/meddraRequest';
import type { MascotWork } from './useMascotWorkState';

export interface ChatMeddraBranchArgs {
  text: string;
  targetCaseSnap: AdrCase;
  targetCaseId: string;
  threadId: string;
  afterUser: ChatMessage[];
  meddraFollowUp: MeddraFollowUp | null;
  localAction?: LocalChatAction | null;
  appendReplyToThread: (threadId: string, fallbackBase: ChatMessage[], reply: ChatMessage) => void;
  showToast: (message: string) => void;
  startMascotWork: (work: MascotWork) => () => void;
  updateMascotWorkBanner: (controller: AbortController, attempt: LlmAttemptInfo) => void;
  showReviewProgress: (controller: AbortController, message: string) => void;
  sendChatRequest: (opts: SendChatRequestOptions) => Promise<LiveChatResult | null>;
}

/**
 * Runs a MedDRA lookup request without touching the document: simple terms/codes use the
 * local path, contextual clinical text sends the full original and request to one low-effort
 * interpretation call with the existing PHI gate, then validates every row against local DB.
 */
export async function runChatMeddraBranch(args: ChatMeddraBranchArgs): Promise<void | 'unresolved'> {
  const {
    text, targetCaseSnap, targetCaseId, threadId, afterUser, meddraFollowUp, localAction,
    appendReplyToThread, showToast, startMascotWork, updateMascotWorkBanner, showReviewProgress, sendChatRequest,
  } = args;
  const controller = new AbortController();
  const stopMascotWork = startMascotWork({
    threadId,
    caseId: targetCaseId,
    activity: 'answer',
    stage: 'write',
    controller,
  });
  try {
    const meddraPatientNames = collectPatientNames(targetCaseSnap, text);
    const structuredMaskTerms = collectStructuredPhiTerms(targetCaseSnap);
    let phiCancelled = false;
    let followUpTerms = meddraFollowUp?.kind === 'lookup' ? [...meddraFollowUp.terms] : undefined;
    const searches = new Map<string, ReturnType<MeddraSearcher>>();
    const search: MeddraSearcher = (term) => {
      const hits = searches.get(term) ?? searchMeddraSafe(term);
      searches.set(term, hits);
      return hits;
    };
    const isExactActiveHit = (hits: Awaited<ReturnType<MeddraSearcher>>, term: string) => {
      const key = compactMeddraKey(term);
      return Boolean(hits?.some((hit) => hit.currency === 'Y' && compactMeddraKey(hit.term) === key));
    };
    // For a bare follow-up token ending with a Korean particle (e.g. "구토는", "구토도"),
    // prefer the raw form if present in the dictionary, otherwise strip the particle when
    // the stem matches an active entry. This keeps behavior consistent with and without "?".
    if (followUpTerms && !isMeddraRecheckRequest(text) && !/[?？!.]$/.test(text.trim())) {
      const resolvedTerms: string[] = [];
      for (const term of followUpTerms) {
        const stem = term.replace(/[은는이가을를도만]$/, '').trim();
        if (stem.length >= 2 && stem !== term) {
          const rawHits = await search(term);
          if (controller.signal.aborted) return;
          if (!isExactActiveHit(rawHits, term)) {
            const stemHits = await search(stem);
            if (controller.signal.aborted) return;
            if (isExactActiveHit(stemHits, stem)) {
              resolvedTerms.push(stem);
              continue;
            }
          }
        }
        resolvedTerms.push(term);
      }
      followUpTerms = resolvedTerms;
    }
    const confirmedEntries = new Set<string>();
    // A multiword follow-up can be an ordinary question. Require a real
    // dictionary entry before inheriting the previous lookup in that case.
    const candidates = followUpTerms
      ? followUpTerms.filter((term) => term.includes(' ') && !extractMeddraCodes(term).length && !isMeddraRecheckRequest(text))
      : ambiguousListEntries(text);
    for (const term of candidates) {
      const hits = await search(term);
      if (controller.signal.aborted) return;
      if (isExactActiveHit(hits, term)) {
        confirmedEntries.add(term);
      } else if (followUpTerms) {
        return 'unresolved';
      }
    }
    const mode = classifyMeddraChatInput(text, targetCaseSnap, { terms: followUpTerms, confirmedEntries });

    const sendModel = async (systemPrompt: string, userPrompt: string, signal?: AbortSignal): Promise<string | null> => {
      const sent = await sendChatRequest({
        actionLabel: 'MedDRA 용어 해석',
        caseId: targetCaseId,
        systemPrompt,
        userPrompt,
        patientNames: meddraPatientNames,
        imagesBase64: [],
        structuredMaskTerms,
        signal: signal ?? controller.signal,
        reasoningEffort: 'low',
        injectStreamReviewBrief: false,
        onAttempt: (attempt) => updateMascotWorkBanner(controller, attempt),
        onProgress: (message) => showReviewProgress(controller, message),
      });
      if (!sent) {
        phiCancelled = true;
        return null;
      }
      if (!sent.ok) {
        if (!sent.offlinePreview && sent.phiCancelled) phiCancelled = true;
        return null;
      }
      return sent.data.reply;
    };

    const combinedTerms = localAction && !followUpTerms
      ? extractMeddraTermsIgnoringLookupClauses(text, targetCaseSnap)
      : null;
    const localTermOverride = followUpTerms
      ? { terms: followUpTerms, fromCurrentCase: false }
      : combinedTerms
        ? { terms: combinedTerms.terms, fromCurrentCase: combinedTerms.fromCurrentCase }
        : {};
    const meddraAction = mode === 'contextual'
      ? await resolveContextualMeddraChat(text, targetCaseSnap, {
          signal: controller.signal,
          search,
          extraContext: localAction ? [localAction.reply] : undefined,
          interpretContextWithAi: async ({ systemPrompt, userPrompt, signal }) => {
            const reply = await sendModel(systemPrompt, userPrompt, signal);
            return reply === null ? null : parseMeddraInterpretation(reply);
          },
        })
      : await resolveLocalMeddraChat(text, targetCaseSnap, {
          signal: controller.signal,
          search,
          ...localTermOverride,
          expandUnmatchedWithAi: async (items, status, signal) => {
            const { systemPrompt, userPrompt } = buildMeddraAiExpansionPrompt(items, status);
            const reply = await sendModel(systemPrompt, userPrompt, signal);
            return reply === null ? null : parseMeddraAiExpansion(reply);
          },
        });
    if (controller.signal.aborted) {
      showToast('작업을 중단했습니다.');
      return;
    }
    if (phiCancelled) {
      showToast('외부 AI 전송을 취소했습니다.');
    }
    const combinedTable = localAction && meddraAction.meddraTable
      ? {
          ...meddraAction.meddraTable,
          notes: [localAction.reply, ...(meddraAction.meddraTable.notes ?? [])],
        }
      : meddraAction.meddraTable;
    const combinedText = localAction
      ? `${localAction.reply}\n\n---\n\n${meddraAction.reply}`
      : meddraAction.reply;
    const combinedMeta = localAction ? `${localAction.meta} · ${meddraAction.meta}` : meddraAction.meta;
    appendReplyToThread(threadId, afterUser, {
      id: `meddra_${crypto.randomUUID()}`,
      sender: 'ai',
      text: combinedText,
      meta: combinedMeta,
      ...(meddraAction.meddra ? { meddraLookup: meddraAction.meddra } : {}),
      ...(combinedTable ? { meddraTable: combinedTable } : {}),
      ...(localAction?.fieldJumps?.length ? { fieldJumps: localAction.fieldJumps } : {}),
    });
  } finally {
    stopMascotWork();
  }
}
