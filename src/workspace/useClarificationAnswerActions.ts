import type { MutableRefObject } from 'react';
import { isClarificationJudgmentRequest } from '../domain/chatActions';
import type { AdrCase, ChatScope, EditQuestionItem, EditQuestionOption, EvalSummary, PolicyMode } from '../types/adr';
import type { ApplyCaseCausalityOptions } from './caseCausality';
import {
  markClarificationNotApplicable,
  markClarificationUnknown,
  normalizeClarificationQuestions,
  setClarificationAnswer,
} from './clarification';
import { applyYearAnswer, isUnreadYearAnswer } from '../domain/yearlessDates';
import { applyClarificationPreview } from './clarificationApply';
import { evaluationSnapshot, evaluationSnapshotMatches } from './evaluationHistory';
import { applyEvalSummaryPatch, applyEvalSummaryPatchWithStatus, type ChecklistItemEditMeta } from './whoChoice';

interface UseClarificationAnswerActionsOptions {
  curCase: AdrCase;
  policy: PolicyMode;
  evaluationWorkSeq: MutableRefObject<number>;
  getCaseById: (id: string) => AdrCase | undefined;
  updateCaseById: (
    targetId: string,
    updater: (prev: AdrCase) => AdrCase,
    pushUndo?: boolean,
    appliedQuestionId?: string | readonly string[] | ((previous: AdrCase, next: AdrCase) => readonly string[]),
  ) => void;
  updateCurCase: (
    updater: (prev: AdrCase) => AdrCase,
    pushUndo?: boolean,
    appliedQuestionId?: string | readonly string[] | ((previous: AdrCase, next: AdrCase) => readonly string[]),
  ) => void;
  createCheckpoint: (targetId: string, reason: 'ai_detail_apply', label: string) => string | undefined;
  applyCaseCausalityFromFacts: (
    targetCase: AdrCase,
    targetPolicy: PolicyMode,
    extraPatch?: Partial<AdrCase>,
    opts?: ApplyCaseCausalityOptions,
  ) => Promise<AdrCase>;
  setChatOpen: (open: boolean) => void;
  setChatScope: (scope: ChatScope) => void;
  handleSendChat: (
    text: string,
    attachments: string[],
    imagesBase64?: string[],
    attachedTexts?: string[],
    options?: { choiceId: 'summary'; clarificationJudgment: true },
  ) => Promise<void>;
  handleJumpToField: (target: { label: string; targetAriaLabel: string }) => void;
  showToast: (msg: string) => void;
}

/**
 * 확인 질문 답변·미리보기 적용·평가창 체크리스트 수정 시
 * AI 재호출 없이 결정론적 인과성/상충 상태를 즉시 재계산하고 저장 경로로 넘긴다.
 */
export function useClarificationAnswerActions({
  curCase,
  policy,
  evaluationWorkSeq,
  getCaseById,
  updateCaseById,
  updateCurCase,
  createCheckpoint,
  applyCaseCausalityFromFacts,
  setChatOpen,
  setChatScope,
  handleSendChat,
  handleJumpToField,
  showToast,
}: UseClarificationAnswerActionsOptions) {
  const recomputeCaseCausality = async (targetCase: AdrCase, opts?: ApplyCaseCausalityOptions) => {
    const targetId = targetCase.id;
    const workId = ++evaluationWorkSeq.current;
    const snapshot = evaluationSnapshot(targetCase);
    const questionsJson = JSON.stringify(targetCase.editQuestionItems ?? []);
    const recomputed = await applyCaseCausalityFromFacts(targetCase, policy, undefined, opts);
    if (workId !== evaluationWorkSeq.current) return;
    if (JSON.stringify(recomputed.evalSummary) === snapshot.evalSummary) return;
    const latest = getCaseById(targetId);
    if (!latest) return;
    if (
      !evaluationSnapshotMatches(snapshot, latest)
      || JSON.stringify(latest.editQuestionItems ?? []) !== questionsJson
    ) {
      return;
    }
    updateCaseById(targetId, (current) => {
      if (
        workId !== evaluationWorkSeq.current
        || !evaluationSnapshotMatches(snapshot, current)
        || JSON.stringify(current.editQuestionItems ?? []) !== questionsJson
      ) {
        return current;
      }
      return { ...current, evalSummary: recomputed.evalSummary };
    });
  };

  const handleAnswerEditQuestion = (
    questionId: string,
    rawAnswer: string,
    option?: EditQuestionOption,
    source: EditQuestionItem['answerSource'] = 'user',
    quote?: string,
    selectedOptions?: string[],
  ) => {
    if (!rawAnswer.trim()) return;
    if (!option && source === 'user' && isClarificationJudgmentRequest(rawAnswer)) {
      const current = getCaseById(curCase.id) || curCase;
      const question = normalizeClarificationQuestions(current.editQuestionItems, current.editQuestions)
        .find((item) => item.id === questionId);
      if (!question) return;
      setChatOpen(true);
      setChatScope('ask');
      void handleSendChat(
        `현재 보고서의 확인 질문에 대해 채팅에만 평가해 주세요. 질문: ${question.question}\n기록이 뒷받침하는 판단과 부족한 근거를 설명해 주세요.`,
        [], [], [], { choiceId: 'summary', clarificationJudgment: true },
      );
      return;
    }
    if (option?.focusTargetAriaLabel) {
      handleJumpToField({ label: option.label, targetAriaLabel: option.focusTargetAriaLabel });
      return;
    }
    const buildNext = (p: AdrCase): AdrCase => {
      const baseItems = normalizeClarificationQuestions(p.editQuestionItems, p.editQuestions);
      const answered = option?.resolution === 'unknown'
        ? markClarificationUnknown(baseItems, questionId, option.label)
        : option?.resolution === 'not_applicable'
          ? markClarificationNotApplicable(baseItems, questionId, option.label)
          : setClarificationAnswer(baseItems, questionId, rawAnswer, option?.structuredValue, selectedOptions);
      // 연도 질문의 답은 표의 연도 없는 날짜에 바로 적용한다.
      const dated = option?.resolution ? p : applyYearAnswer(p, baseItems.find((item) => item.id === questionId), rawAnswer);
      return {
        ...dated,
        editQuestionItems: answered.map((item) => (item.id === questionId
          ? { ...item, answerSource: source, supplementalQuote: quote?.trim() || undefined }
          : item)),
      };
    };
    const currentBase = getCaseById(curCase.id) || curCase;
    const answeredQuestion = normalizeClarificationQuestions(currentBase.editQuestionItems, currentBase.editQuestions)
      .find((item) => item.id === questionId);
    const affectsCausality = Boolean(
      option?.structuredValue
      || answeredQuestion?.slot === 'dechallenge'
      || answeredQuestion?.slot === 'dechallenge_result'
      || answeredQuestion?.slot === 'rechallenge'
      || answeredQuestion?.slot === 'alternative_cause',
    );
    if (!option && isUnreadYearAnswer(answeredQuestion, rawAnswer)) {
      showToast('연도를 읽지 못했습니다. 2021년처럼 적거나 선택지를 골라 주세요.');
      return;
    }
    const nextForCalc = buildNext(currentBase);
    const datesChanged = nextForCalc.adrRows !== currentBase.adrRows;
    updateCurCase(buildNext, true);
    showToast('확인한 답변을 저장했습니다.');
    if (affectsCausality || datesChanged) {
      void recomputeCaseCausality(nextForCalc);
    }
  };

  const handleApplyAnswer = (id: string) => {
    const current = getCaseById(curCase.id) || curCase;
    const question = normalizeClarificationQuestions(current.editQuestionItems, current.editQuestions)
      .find((item) => item.id === id);
    const selected = question?.options.filter((item) => item.value === question.selectedOption) || [];
    const option = question?.status === 'answered' && selected.length === 1 ? selected[0] : undefined;
    const preview = option?.preview || (option?.replaceOrig && (!option.target || option.target === 'detail')
      ? { target: 'detail' as const, field: 'detail', before: option.replaceOrig, after: option.value }
      : option?.replaceOrig && (option.target === 'suspect' || option.target === 'concom' || option.target === 'adr')
        ? { target: option.target, field: option.target === 'adr' ? 'term' : 'drug', rowKey: option.replaceOrig, before: option.replaceOrig, after: option.value }
        : undefined);
    if (!preview || applyClarificationPreview(current, preview) === current) {
      showToast('변경할 위치가 달라졌거나 답변을 다시 확인해야 합니다.');
      return false;
    }
    createCheckpoint(current.id, 'ai_detail_apply', '확인 질문 변경 적용 전');
    const nextForCalc = applyClarificationPreview(current, preview);
    updateCurCase((p) => {
      const q = normalizeClarificationQuestions(p.editQuestionItems, p.editQuestions).find((item) => item.id === id);
      const matching = q?.options.filter((item) => item.value === q.selectedOption) || [];
      return q?.status === 'answered' && matching.length === 1 && JSON.stringify(matching[0]) === JSON.stringify(option)
        ? applyClarificationPreview(p, preview)
        : p;
    }, true, id);
    void recomputeCaseCausality(nextForCalc);
    return true;
  };

  const handleUpdateEvalSummary = (patch: Partial<EvalSummary>, silent?: boolean, meta?: ChecklistItemEditMeta) => {
    const base = getCaseById(curCase.id) || curCase;
    const { next: nextForCalc, status } = applyEvalSummaryPatchWithStatus(base, patch, meta);
    if (status === 'rejected') {
      showToast('편집 대상이 변경되었거나 삭제되어 반영하지 않았습니다. 현재 대상을 다시 확인해 주세요.');
      return;
    }
    if (status === 'unchanged') {
      return;
    }
    updateCaseById(base.id, (p) => applyEvalSummaryPatch(p, patch, meta), !silent);
    if (!silent) {
      showToast(meta?.toastMessage ?? '인과성 · 중증도 판정을 반영했습니다.');
      if ('korItems' in patch || 'naranjoItems' in patch || 'whoLockedFor' in patch || Boolean(meta?.action)) {
        void recomputeCaseCausality(nextForCalc, { preserveCtcaeSae: true });
      }
    }
  };

  return {
    handleAnswerEditQuestion,
    handleApplyAnswer,
    handleUpdateEvalSummary,
  };
}
