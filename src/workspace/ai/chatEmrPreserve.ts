import type { AdrCase, ChatSendOptions } from '../../types/adr';
import { extractChatEmrCandidate } from '../../domain/chatActions';
import { preservePastedEmr } from '../writingDraft';
import { applyEmrIndexStamp, type EmrIndexStamp } from '../emrIndexSync';

export interface PreserveChatEmrArgs {
  targetCaseId: string;
  targetCaseSnap: AdrCase;
  requestText: string;
  attachedTexts: string[];
  options?: ChatSendOptions;
  intent: 'casual' | 'question' | 'report';
  effectiveScope: string;
  readOnlyRequest: boolean;
  updateCaseById: (id: string, updater: (prev: AdrCase) => AdrCase, pushUndo?: boolean) => void;
}

/** 빈 A4에 채팅 write·.txt 첨부·adopt_emr_write로 보낸 EMR 원문 후보를 고른다. */
export function resolveChatEmrSource(args: PreserveChatEmrArgs): string {
  if (!args.targetCaseId) return '';
  if (args.targetCaseSnap.detail.trim() || args.targetCaseSnap.rawEmr.trim()) return '';
  if (args.intent !== 'report' || args.readOnlyRequest) return '';
  if (args.options?.choiceId === 'adopt_emr_edit') return '';
  const scopeAllows = args.effectiveScope === 'write' || args.options?.choiceId === 'adopt_emr_write';
  if (!scopeAllows) return '';
  const attached = args.attachedTexts.map((item) => item.trim()).filter(Boolean).join('\n\n');
  const candidate = args.options?.emrCandidateText?.trim() || '';
  return candidate || attached || extractChatEmrCandidate(args.requestText, []);
}

export function preserveChatRawEmr(current: AdrCase, pastedText: string): AdrCase {
  const preserved = preservePastedEmr(current, pastedText);
  if (preserved === current) return current;
  return { ...preserved, rawEmrLocked: true };
}

/** 보고서 반영 커밋에서 빈 A4의 EMR 원문을 rawEmr에 보존하고 인덱스 스탬프를 함께 남긴다. */
export function withPreservedChatEmr(
  current: AdrCase,
  rawText: string,
  stamp: EmrIndexStamp | null,
): AdrCase {
  if (!rawText) return current;
  const preserved = preserveChatRawEmr(current, rawText);
  return preserved === current ? current : applyEmrIndexStamp(preserved, stamp);
}
