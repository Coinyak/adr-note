import type { AdrCase, ReportConfig } from '../../types/adr';
import { passiveLocalLookupKinds, resolveLocalChatAction } from '../../domain/chatActions';

/** Builds automatic local blank/date lookup blocks for clinical questions without manual chips. */
export function buildPassiveRagBlocks(
  requestText: string,
  activeReportConfig: ReportConfig,
  targetCaseSnap: AdrCase,
  activeCaseReportRules: string[],
): string[] {
      // 별도 칩 없이도 빈칸·날짜 조회가 필요한 임상 질문에는 로컬 조회 결과를
      // 문맥으로 자동 첨부(passive RAG)해 LLM이 근거와 함께 답하게 한다.
      const passiveRagBlocks: string[] = [];
      const passiveKinds = passiveLocalLookupKinds(requestText);
      if (passiveKinds.blanks) {
        const action = resolveLocalChatAction(
          '이 보고서에서 빈칸만 알려줘.',
          activeReportConfig.customRules,
          targetCaseSnap,
          activeCaseReportRules,
        );
        if (action) passiveRagBlocks.push(`[로컬 조회 · 빈칸 확인]
${action.reply}`);
      }
      if (passiveKinds.dates) {
        const action = resolveLocalChatAction(
          '날짜가 맞는지도 봐줘.',
          activeReportConfig.customRules,
          targetCaseSnap,
          activeCaseReportRules,
        );
        if (action) passiveRagBlocks.push(`[로컬 조회 · 날짜 확인]
${action.reply}`);
      }
  return passiveRagBlocks;
}
