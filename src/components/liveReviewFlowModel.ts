import type { ChatMessage } from '../types/adr';
import type { CompletedMascotWork } from '../workspace/ai/useMascotWorkState';
import type { MascotActivity } from './Mascot';

export type FlowTone = 'running' | 'success' | 'error';

export interface FlowEntry {
  id: number;
  at: number;
  stage: string;
  summary: string;
  tone: FlowTone;
}

export interface CompletionSummary {
  title: string;
  detail: string;
  at: number;
  tone: Exclude<FlowTone, 'running'>;
}

export const MAX_LOG_ENTRIES = 40;

export const ACTIVITY_LABELS: Record<MascotActivity, string> = {
  answer: 'AI 요청',
  draft: 'AI 작성',
  edit: 'AI 첨삭',
  review: 'AI 요청',
};

export const COMPLETION_DETAILS: Record<MascotActivity, string> = {
  answer: '답변을 정리했어요',
  draft: '초안을 정리했어요',
  edit: '첨삭 제안을 정리했어요',
  review: '검토 결과를 정리했어요',
};

export function stageFor(message: string, activity: MascotActivity): string {
  if (/(실패|오류)/.test(message)) return '오류';
  if (/(근거 링크|라벨 발견|문헌 발견)/.test(message)) return '근거 링크';
  if (/(인용|PMID|DOI)/i.test(message)) return '인용 감사';
  if (/(MedDRA)/i.test(message)) return 'MedDRA';
  if (/(문헌|조회|검색|약학정보원|OpenFDA|FDA|DailyMed|PubMed|식약처|RxNorm|의약품안전나라)/i.test(message)) {
    return '문헌 조회';
  }
  if (/(규칙|인과성 평가|평가 완료)/.test(message)) return '로컬 규칙';
  if (/(AI|모델|검토의견|응답)/.test(message)) return 'AI 요청';
  return ACTIVITY_LABELS[activity];
}

export function toneFor(message: string): FlowTone {
  if (/(실패|오류)/.test(message)) return 'error';
  if (/(완료|수신|결과|발견|매핑|0건)/.test(message)) return 'success';
  return 'running';
}

export function isFailedMessage(message?: Pick<ChatMessage, 'sender' | 'text' | 'meta'>): boolean {
  if (!message || message.sender !== 'ai') return false;
  return /(AI 연결 오류|AI 호출에 실패했습니다|AI 리뷰에 실패했습니다|형식 오류|작업을 중단했습니다)/.test(
    `${message.meta} ${message.text}`,
  );
}

export function settleRunningEntries(entries: FlowEntry[], tone: Exclude<FlowTone, 'running'>): FlowEntry[] {
  return entries.map((entry) => (entry.tone === 'running' ? { ...entry, tone } : entry));
}

/**
 * Rebuild a conversation's own completed log after the user returns to it.
 * The stored work id, time, status, and lines are authoritative; the current
 * thread's latest message only refines failure detection.
 */
export function buildRestoredFlow(
  work: CompletedMascotWork,
  latestMessage: Pick<ChatMessage, 'sender' | 'text' | 'meta'> | undefined,
  nextId: () => number,
): {
  entries: FlowEntry[];
  completion: CompletionSummary;
  expanded: boolean;
  terminalStage: '취소' | '실패' | null;
} {
  const cancelled = work.status === 'cancelled';
  // A4 `AI 작성` 완료는 직전 채팅 실패 메시지를 실패 배지로 물려받지 않는다.
  // 채팅에서 시작한 쓰기·첨삭·리뷰 요청의 실패는 최신 채팅 메시지로 계속 판별한다.
  const failed =
    work.status === 'failed' ||
    (work.origin !== 'a4_writing' && isFailedMessage(latestMessage));
  const tone: Exclude<FlowTone, 'running'> = cancelled || failed ? 'error' : 'success';
  const entries = work.lines.map((summary) => ({
    id: nextId(),
    at: work.completedAt,
    stage: stageFor(summary, work.activity),
    summary,
    tone: toneFor(summary),
  }));
  if (cancelled || failed) {
    entries.push({
      id: nextId(),
      at: work.completedAt,
      stage: cancelled ? '취소' : '실패',
      summary: cancelled ? '사용자가 작업을 중단했습니다.' : '요청을 완료하지 못했습니다.',
      tone: 'error',
    });
  }
  const lastMeaningful = [...work.lines].reverse().find((line) => line.trim());
  return {
    entries: settleRunningEntries(entries.slice(-MAX_LOG_ENTRIES), tone === 'error' ? 'error' : 'success'),
    completion: {
      title: cancelled ? '취소' : failed ? '실패' : `${ACTIVITY_LABELS[work.activity]} 완료`,
      detail: cancelled
        ? '사용자가 작업을 중단했습니다.'
        : failed
          ? '요청을 완료하지 못했습니다.'
          : lastMeaningful || COMPLETION_DETAILS[work.activity],
      at: work.completedAt,
      tone,
    },
    expanded: cancelled || failed,
    terminalStage: cancelled ? '취소' : failed ? '실패' : null,
  };
}
