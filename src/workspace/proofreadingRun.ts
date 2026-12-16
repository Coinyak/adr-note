import type { AdrCase, EditQuestionItem, FixSuggestion, StructuredProposal, QuestionsStatus } from '../types/adr';

import { type sendLlmChatSafe } from '../services/tauri/ai';
import type { ParseAdrUpdateResult } from '../domain/adrUpdate';
import { collectPatientNames } from '../utils/phiMask';
import { formatModelNotFoundHint, isModelNotFoundError } from '../utils/llmModels';
import { buildAiProofreading, buildLocalProofreading } from './proofreading';

interface ProofreadingInput {
  snapshot: AdrCase;
  dictionary: string[];
  systemPrompt: string;
  userPrompt?: string;
  signal: AbortSignal;
  todayIso?: string;
}
interface ProofreadingRequest {
  actionLabel: string;
  systemPrompt: string;
  userPrompt: string;
  patientNames: string[];
  proofread: boolean;
  signal: AbortSignal;
}
type ProofreadingCall = (request: ProofreadingRequest) => Promise<{
  live: Awaited<ReturnType<typeof sendLlmChatSafe>>;
  parsed: ParseAdrUpdateResult | null;
}>;
interface ProofreadingPatch { fixes: FixSuggestion[]; questions: EditQuestionItem[]; proposals: StructuredProposal[] }
export interface ProofreadingResult {
  ok: boolean;
  questionsStatus?: QuestionsStatus;
  cleanReply: string;
  meta: string;
  patch?: ProofreadingPatch;
  cards: 'always' | 'if-fixes' | 'none';
  error?: string;
  offlinePreview?: boolean;
  formatError?: boolean;
}

/** Execute the request and prepare a proposal-only patch; the caller owns state updates. */
export async function runProofreading(input: ProofreadingInput, call: ProofreadingCall): Promise<ProofreadingResult> {
  const { snapshot, dictionary, signal } = input;
  const source = snapshot.detail.trim() || snapshot.rawEmr.trim();
  // 본문·EMR 원문은 buildReportSystemPrompt의 [현재 보고서]에 이미 포함되어 있으므로
  // 사용자 프롬프트에 다시 붙이지 않아 초장문 EMR이 2~3중으로 전송되지 않게 한다.
  const prompt = input.userPrompt || '다음 내용 전체(처방·투약·간호기록 포함)를 끝까지 대조해 ① 오타·정확한 제품명/제형·임상 표현 첨삭(edits), ② 날것의 EMR이라면 보고서용 상세내용 정리본(revisedDetail), ③ 애매하거나 확인이 필요한 선택지 질문(questions), ④ 표 구조화 제안(제목·환자·이상반응·의심약·병용약)을 만들어 주세요.';
  const { live, parsed } = await call({ actionLabel: '첨삭 요청', systemPrompt: input.systemPrompt, userPrompt: prompt, patientNames: collectPatientNames(snapshot, prompt), proofread: true, signal });
  if (signal.aborted) {
    const message = '작업을 중단했습니다.';
    return { ok: false, cleanReply: message, meta: '중단됨', error: message, cards: 'none' };
  }
  const local = buildLocalProofreading(source, snapshot, dictionary, input.todayIso);
  const fallback = { fixes: local.fixes, questions: local.questions, proposals: [] };
  if (!live.ok) {
    if (live.offlinePreview) {
      const message = local.fixes.length > 0 ? `제안 ${local.fixes.length}건을 생성했습니다. (원문은 적용 전까지 유지)` : 'AI가 수정할 부분을 찾지 못했습니다. (오타·구어체 규칙 검사 완료)';
      return { ok: true, cleanReply: message, meta: '규칙 첨삭', patch: fallback, cards: 'always', offlinePreview: true };
    }
    const notFoundHint = isModelNotFoundError(live.error) ? formatModelNotFoundHint() : '';
    const message = local.fixes.length > 0
      ? `규칙 제안 ${local.fixes.length}건 생성 (AI 연결 오류: ${live.error}${notFoundHint})`
      : `AI 첨삭 실패: ${live.error}${notFoundHint}`;
    return { ok: local.fixes.length > 0, cleanReply: message, meta: 'AI 연결 오류', patch: fallback, cards: 'if-fixes', error: live.error };
  }
  if (!parsed || !parsed.ok) {
    const message = local.fixes.length > 0 ? `AI 응답 형식 오류로 규칙 제안 ${local.fixes.length}건만 표시했습니다.` : 'AI가 문서에 반영할 변경을 만들지 못했습니다(형식 오류). 다시 시도해 주세요.';
    return { ok: false, cleanReply: message, meta: `${live.data.providerUsed} · 형식 오류`, patch: fallback, cards: 'none', formatError: true };
  }
  const patch = buildAiProofreading(source, snapshot, dictionary, parsed, input.todayIso);
  const total = patch.fixes.length + patch.proposals.length;
  const hasDetail = patch.proposals.some((proposal) => proposal.kind === 'detail');
  const tableCount = patch.proposals.filter((proposal) => ['adr', 'suspect', 'concom'].includes(proposal.kind)).length;
  const message = total > 0
    ? `첨삭 제안 ${patch.fixes.length}건${patch.proposals.length > 0 ? ` 및 정리·구조화 제안 ${patch.proposals.length}건` : ''}을 준비했습니다.${hasDetail ? ' 본문 정리본은 [정리본 적용]을 눌러야 반영되며,' : ''}${tableCount > 0 ? ` 표 제안 ${tableCount}건은 오른쪽에서 확인한 뒤 [모두 적용]을 눌러 주세요.` : ''} 적용 전까지 본문은 변경되지 않습니다.`
    : 'AI가 수정할 부분을 찾지 못했습니다.';
  return { ok: true, questionsStatus: parsed.data.questionsStatus, cleanReply: message, meta: `${live.data.providerUsed}${live.data.modelUsed ? ` (${live.data.modelUsed})` : ''}${live.data.phiMasked ? ' · PHI 보호됨' : ''}`, patch, cards: 'always' };
}
