import type { ChatScope, ChatStructuredContext } from '../../types/adr';
import { hasExplicitEdgeQuestion, isMeddraLookupRequest, looksLikeLongClinicalPaste, parseChatRuleCommand } from '../../domain/chatActions';
import { isWriteForbiddenForScope, refersToReport } from '../../domain/chatRequest';
import { isMedicalQuestion } from '../../utils/medicalSources';
import { evaluateChatExecution } from '../../workspace/ai/chatRequestPlan';

interface Props {
  context: ChatStructuredContext;
  draft: string;
  scope: ChatScope;
  attached: boolean;
  includeReport: boolean;
  onInclude: (include: boolean) => void;
  onExecute: () => void;
}

/** Preview is advisory. Switching mode never submits text or confirms a change. */
export function ChatRequestPreview({ context, draft, scope, attached, includeReport, onInclude, onExecute }: Props) {
  const forceLongPasteWrite =
    scope === 'write' &&
    (context.document?.detailLength ?? 0) === 0 &&
    !isMeddraLookupRequest(draft) &&
    !hasExplicitEdgeQuestion(draft) &&
    looksLikeLongClinicalPaste(draft);
  const decision = evaluateChatExecution({
    text: draft,
    scope,
    forceLongPasteWrite,
    hasAttachments: attached,
    medicalQuestion: isMedicalQuestion(draft),
  });
  const blockedByText = isWriteForbiddenForScope(decision.writeScope, scope === 'ask' ? undefined : scope);
  const rule = !attached && !blockedByText && parseChatRuleCommand(draft);
  const lookup = !attached && !rule && isMeddraLookupRequest(draft);
  const selection = context.selection?.text;
  const change = context.lastAppliedChange;
  const automatic = Boolean(selection) || refersToReport(draft) ||
    decision.writeScope.prohibited.some((target) => target !== 'rules') ||
    attached || decision.paste;
  const allowInclude = scope === 'ask' && draft && !automatic && !lookup && !rule;
  const execute = decision.execute;
  const summary = () => {
    if (rule && scope === 'ask') return '질문에서는 규칙이 바뀌지 않아요.';
    if (rule) return [
      rule.scope === 'global' ? '공통 규칙 · 저장 전 확인' : '이번 보고서 규칙',
      rule.remainingRequest ? '이어서 처리' : '',
    ].filter(Boolean).join(' · ');
    if (lookup) return 'MedDRA 조회 · 문서 변경 없음';
    if (execute) return '현재 보고서 · 실행 요청';
    if (automatic || includeReport) return '현재 보고서 참고 · 답변만';
    return draft ? '필요한 항목 자동 조회 · 답변만' : '대화 맥락 자동 선택';
  };
  return (
    <div className="composer-context-summary" aria-label="AI에 전달할 현재 맥락">
      <div className="chat-plan-line">
        <span>{summary()}</span>
        {rule && scope === 'ask' && <button type="button" onClick={onExecute}>실행으로 전환</button>}
        {allowInclude && (
          <button type="button" aria-pressed={includeReport} onClick={() => onInclude(!includeReport)}>
            {includeReport ? '자동 선택으로' : '현재 보고서 참고'}
          </button>
        )}
      </div>
      {selection && (
        <details>
          <summary>선택 영역 {selection.length}자 · 선택한 문장 보기</summary>
          <p>{selection}</p>
        </details>
      )}
      {change && (
        <details>
          <summary>직전 AI 수정 · {change.label}</summary>
          <p>{change.summaryBefore} → {change.summaryAfter}</p>
        </details>
      )}
    </div>
  );
}
