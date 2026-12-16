import type { AdrCase, ChatMessage } from '../../types/adr';
import type { EmrSpanSearchHit } from '../../types/emrIndex';
import type { sendLlmChatSafe } from '../../services/tauri/ai';
import type { parseAdrUpdateResponse } from '../../domain/adrUpdate';
import type { MedicalSource } from '../../utils/medicalSources';

export interface PendingChatWriteNotice {
  id: string;
  targetCaseId: string;
  baseline: Pick<AdrCase, 'title' | 'detail'>;
  parsed: Extract<ReturnType<typeof parseAdrUpdateResponse>, { ok: true }>;
  fallbackApplied: string[];
  fallbackConflicted: string[];
  cleanReply: string;
  live: Extract<Awaited<ReturnType<typeof sendLlmChatSafe>>, { ok: true }>;
  medicalSources?: MedicalSource[];
  emrRepullHits?: EmrSpanSearchHit[];
  threadId: string;
  writeRequestId: number;
  controller: AbortController;
  fallbackMessages: ChatMessage[];
  contextSnapshot?: string;
}
