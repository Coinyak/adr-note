import { useEffect, useState } from 'react';
import type { AdrCase } from '../types/adr';
import { clarificationQueue, normalizeClarificationQuestions } from './clarification';

export interface QuestionDockNav {
  canPrevious: boolean;
  canNext: boolean;
  onPrevious: () => void;
  onNext: () => void;
}

/** A4 확인 질문 도크의 큐 순서, 현재 질문, 답변 상태와 무관한 이전/다음 이동을 관리한다. */
export function useQuestionDock(curCase: AdrCase) {
  const [priorityAnswerId, setPriorityAnswerId] = useState<string | null>(null);
  const [questionQueue, setQuestionQueue] = useState<{ caseId: string; ids: string[] }>({
    caseId: '',
    ids: [],
  });
  const orderedQuestions = normalizeClarificationQuestions(curCase.editQuestionItems, curCase.editQuestions);
  const { ids: queueIds, active: activeQuestion, progress } = clarificationQueue(
    orderedQuestions,
    questionQueue.caseId === curCase.id ? questionQueue.ids : [],
    questionQueue.caseId === curCase.id ? priorityAnswerId : null,
  );
  const activeIndex = activeQuestion ? queueIds.indexOf(activeQuestion.id) : -1;
  const previousQuestionId = activeIndex > 0 ? queueIds[activeIndex - 1] : null;
  const nextQuestionId = activeIndex >= 0 && activeIndex < queueIds.length - 1
    ? queueIds[activeIndex + 1]
    : null;
  const queueKey = JSON.stringify(queueIds);
  useEffect(() => {
    setQuestionQueue((previous) => (
      previous.caseId === curCase.id && JSON.stringify(previous.ids) === queueKey
        ? previous
        : { caseId: curCase.id, ids: JSON.parse(queueKey) as string[] }
    ));
  }, [curCase.id, queueKey]);
  const hasNextOpenQuestion = Boolean(
    activeQuestion &&
    orderedQuestions.some((question) =>
      (question.status === 'open' || question.status === 'reopened') && question.id !== activeQuestion.id),
  );
  const questionNav: QuestionDockNav | undefined = queueIds.length >= 2 && activeQuestion
    ? {
        canPrevious: previousQuestionId !== null,
        canNext: nextQuestionId !== null,
        onPrevious: () => {
          if (previousQuestionId) setPriorityAnswerId(previousQuestionId);
        },
        onNext: () => {
          if (nextQuestionId) setPriorityAnswerId(nextQuestionId);
        },
      }
    : undefined;

  return {
    setPriorityAnswerId,
    activeQuestion,
    progress,
    hasNextOpenQuestion,
    questionNav,
  };
}
