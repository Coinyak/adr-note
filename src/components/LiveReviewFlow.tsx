import React, { useEffect, useRef, useState } from 'react';
import type { ChatMessage } from '../types/adr';
import type { MascotActivity } from './Mascot';
import { useElapsedSeconds } from '../workspace/useElapsedSeconds';
import './LiveReviewFlow.css';

type FlowTone = 'running' | 'success' | 'error';

interface FlowEntry {
  id: number;
  at: number;
  stage: string;
  summary: string;
  tone: FlowTone;
}

interface LiveReviewFlowProps {
  activity?: MascotActivity;
  activityLines?: string[];
  activityStartedAt?: number;
  label?: string;
  cancelledActivity?: MascotActivity;
  cancellationSerial?: number;
  latestMessage?: Pick<ChatMessage, 'sender' | 'text' | 'meta'>;
  errorMessage?: string;
  contextKey: string;
}

const MAX_ENTRIES = 6;

const ACTIVITY_LABELS: Record<MascotActivity, string> = {
  answer: 'AI 요청',
  draft: 'AI 작성',
  edit: 'AI 첨삭',
  review: 'AI 요청',
};

function formatTime(timestamp: number): string {
  const date = new Date(timestamp);
  return [date.getHours(), date.getMinutes(), date.getSeconds()]
    .map((part) => String(part).padStart(2, '0'))
    .join(':');
}

function stageFor(message: string, activity: MascotActivity): string {
  if (/(실패|오류)/.test(message)) return '오류';
  if (/(문헌|조회|약학정보원|OpenFDA|FDA)/i.test(message)) return '문헌 조회';
  if (/(규칙|인과성 평가|평가 완료)/.test(message)) return '로컬 규칙';
  if (/(AI|모델|검토의견|응답)/i.test(message)) return 'AI 요청';
  return ACTIVITY_LABELS[activity];
}

function toneFor(message: string): FlowTone {
  if (/(실패|오류)/.test(message)) return 'error';
  if (/(완료|수신|결과|0건)/.test(message)) return 'success';
  return 'running';
}

function isFailedMessage(message?: Pick<ChatMessage, 'sender' | 'text' | 'meta'>): boolean {
  if (!message || message.sender !== 'ai') return false;
  return /(AI 연결 오류|AI 호출에 실패했습니다|AI 리뷰에 실패했습니다|형식 오류|작업을 중단했습니다)/.test(
    `${message.meta} ${message.text}`,
  );
}

function lastEntry(entries: FlowEntry[]): FlowEntry | undefined {
  return entries[entries.length - 1];
}

/**
 * 작업이 끝난 뒤 이전 진행 문구가 계속 `진행 중`처럼 보이지 않도록
 * 남아 있는 running 항목을 완료/실패/취소 상태로 마감한다.
 */
function settleRunningEntries(entries: FlowEntry[], tone: Exclude<FlowTone, 'running'>): FlowEntry[] {
  return entries.map((entry) => (entry.tone === 'running' ? { ...entry, tone } : entry));
}

function formatElapsed(totalSeconds: number): string {
  return `${Math.floor(totalSeconds / 60)}분 ${totalSeconds % 60}초`;
}

function newMessagesSince(previous: string[], current: string[]): string[] {
  const overlapLimit = Math.min(previous.length, current.length);
  for (let overlap = overlapLimit; overlap > 0; overlap -= 1) {
    const previousTail = previous.slice(-overlap);
    const currentHead = current.slice(0, overlap);
    if (previousTail.every((message, index) => message === currentHead[index])) {
      return current.slice(overlap);
    }
  }
  return current;
}

export const LiveReviewFlow: React.FC<LiveReviewFlowProps> = ({
  activity,
  activityLines,
  activityStartedAt,
  label,
  cancelledActivity,
  cancellationSerial = 0,
  latestMessage,
  errorMessage,
  contextKey,
}) => {
  const [entries, setEntries] = useState<FlowEntry[]>([]);
  const [expanded, setExpanded] = useState(false);
  const elapsedSeconds = useElapsedSeconds(activityStartedAt);
  const previousActivityRef = useRef<MascotActivity | undefined>(activity);
  const previousLinesRef = useRef<string[]>([]);
  const nextIdRef = useRef(0);
  const startCancellationSerialRef = useRef(cancellationSerial);
  const previousContextRef = useRef(contextKey);
  const lastActivityRef = useRef<MascotActivity | undefined>(activity);
  const listRef = useRef<HTMLOListElement | null>(null);

  const append = (newEntries: FlowEntry[]) => {
    if (newEntries.length === 0) return;
    setEntries((previous) => [...previous, ...newEntries].slice(-MAX_ENTRIES));
  };

  const makeEntries = (messages: string[], workActivity: MascotActivity): FlowEntry[] => {
    const now = Date.now();
    return messages.map((message) => ({
      id: nextIdRef.current++,
      at: now,
      stage: stageFor(message, workActivity),
      summary: message,
      tone: toneFor(message),
    }));
  };

  useEffect(() => {
    if (previousContextRef.current === contextKey) return;
    previousContextRef.current = contextKey;
    previousActivityRef.current = undefined;
    lastActivityRef.current = undefined;
    previousLinesRef.current = [];
    setEntries([]);
    setExpanded(false);
  }, [contextKey]);

  useEffect(() => {
    const previous = previousActivityRef.current;
    if (activity && activity !== previous) {
      previousLinesRef.current = [];
      lastActivityRef.current = activity;
      startCancellationSerialRef.current = cancellationSerial;
      setExpanded(false);
      const startMessage = label || ACTIVITY_LABELS[activity];
      setEntries(makeEntries([startMessage], activity));
    } else if (!activity && previous) {
      setEntries((current) => {
        const cancelled =
          cancelledActivity === previous && cancellationSerial > startCancellationSerialRef.current;
        const failed =
          (previous === 'review' && Boolean(errorMessage?.trim())) || isFailedMessage(latestMessage);
        const localRuleRan = current.some((entry) => entry.stage === '로컬 규칙');
        const finished: FlowEntry = {
          id: nextIdRef.current++,
          at: Date.now(),
          stage: cancelled ? '취소' : failed ? '실패' : localRuleRan ? '로컬 규칙' : ACTIVITY_LABELS[previous],
          summary: cancelled
            ? '사용자가 작업을 중단했습니다.'
            : failed
              ? '요청을 완료하지 못했습니다.'
              : localRuleRan
                ? '규칙 평가를 완료했습니다.'
                : '작업을 완료했습니다.',
          tone: cancelled || failed ? 'error' : 'success',
        };
        const settled = settleRunningEntries(current, cancelled || failed ? 'error' : 'success');
        return [...settled, finished].slice(-MAX_ENTRIES);
      });
    }
    previousActivityRef.current = activity;
  }, [activity, cancellationSerial, cancelledActivity, errorMessage, label, latestMessage]);

  useEffect(() => {
    const incoming = activityLines || [];
    if (!activity) {
      previousLinesRef.current = incoming;
      return;
    }
    const fresh = newMessagesSince(previousLinesRef.current, incoming);
    append(makeEntries(fresh, activity));
    previousLinesRef.current = incoming;
  }, [activity, activityLines]);

  useEffect(() => {
    if (
      activity ||
      !cancelledActivity ||
      cancellationSerial <= startCancellationSerialRef.current
    ) return;
    setEntries((current) => {
      const settled = settleRunningEntries(current, 'error');
      if (lastEntry(settled)?.stage === '취소') return settled;
      const withoutCompletion = lastEntry(settled)?.tone === 'success' ? settled.slice(0, -1) : settled;
      const cancelled: FlowEntry = {
        id: nextIdRef.current++,
        at: Date.now(),
        stage: '취소',
        summary: '사용자가 작업을 중단했습니다.',
        tone: 'error',
      };
      return [...withoutCompletion, cancelled].slice(-MAX_ENTRIES);
    });
  }, [activity, cancellationSerial, cancelledActivity]);

  useEffect(() => {
    const reviewFailed = lastActivityRef.current === 'review' && Boolean(errorMessage?.trim());
    if (activity || (!reviewFailed && !isFailedMessage(latestMessage))) return;
    setEntries((current) => {
      const settled = settleRunningEntries(current, 'error');
      if (lastEntry(settled)?.stage === '실패') return settled;
      const withoutCompletion = lastEntry(settled)?.tone === 'success' ? settled.slice(0, -1) : settled;
      const failed: FlowEntry = {
        id: nextIdRef.current++,
        at: Date.now(),
        stage: '실패',
        summary: '요청을 완료하지 못했습니다.',
        tone: 'error',
      };
      return [...withoutCompletion, failed].slice(-MAX_ENTRIES);
    });
  }, [activity, errorMessage, latestMessage]);

  useEffect(() => {
    const list = listRef.current;
    if (list) list.scrollTop = list.scrollHeight;
  }, [entries]);

  const flowBody = (recent: boolean) => {
    const latest = entries[entries.length - 1];
    const hasIssue = entries.some((entry) => entry.tone === 'error');
    // 진행 중(!recent)이나 오류·중단(hasIssue)은 단계 목록을 바로 펼치고, 정상 완료 후에는 1줄 요약으로 접는다.
    const showList = expanded || !recent || hasIssue;
    return (
      <>
        <button
          type="button"
          className="live-review-flow__toggle"
          aria-expanded={showList}
          onClick={() => setExpanded((prev) => !prev)}
        >
          <span className="live-review-flow__pulse" aria-hidden="true" />
          <span className="live-review-flow__summary-top">
            {latest?.summary || (recent ? '작업을 완료했습니다.' : '보고서를 검토하고 있어요')}
          </span>
          <span className="live-review-flow__count">
            {!recent && activityStartedAt !== undefined ? `${formatElapsed(elapsedSeconds)} · ` : ''}{entries.length}단계 {showList ? '▴' : '▾'}
          </span>
        </button>
        {!recent && elapsedSeconds >= 30 && (
          <div className="live-review-flow__hint" title="필요하면 작업을 중단할 수 있습니다.">필요하면 작업을 중단할 수 있습니다.</div>
        )}
        {showList && (
          <ol className="live-review-flow__entries" ref={listRef}>
            {entries.map((entry) => (
              <li className={`live-review-flow__entry is-${entry.tone}`} key={entry.id}>
                <time dateTime={new Date(entry.at).toISOString()}>{formatTime(entry.at)}</time>
                <span className="live-review-flow__stage">{entry.stage}</span>
                <span className="live-review-flow__summary" title={entry.summary}>{entry.summary}</span>
              </li>
            ))}
          </ol>
        )}
      </>
    );
  };

  if (!activity) {
    return (
      <>
        <div className="chat-mascot-status" role="status" />
        {entries.length > 0 && (
          <section
            className="live-review-flow live-review-flow--recent"
            aria-label="최근 리뷰 흐름"
          >
            {flowBody(true)}
          </section>
        )}
      </>
    );
  }

  return (
    <div className="chat-mascot-status live-review-flow" role="status" aria-label="실시간 리뷰 흐름">
      {flowBody(false)}
    </div>
  );
};
