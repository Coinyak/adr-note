import React, { useCallback, useEffect, useRef, useState } from 'react';
import type { ChatMessage } from '../types/adr';
import type { MascotActivity } from './Mascot';
import type { CompletedMascotWork } from '../workspace/ai/useMascotWorkState';
import { useElapsedSeconds } from '../workspace/useElapsedSeconds';
import {
  ACTIVITY_LABELS,
  COMPLETION_DETAILS,
  MAX_LOG_ENTRIES,
  buildRestoredFlow,
  isFailedMessage,
  settleRunningEntries,
  stageFor,
  toneFor,
  type CompletionSummary,
  type FlowEntry,
  type FlowTone,
} from './liveReviewFlowModel';
import './LiveReviewFlow.css';

interface ParsedLogMessage {
  text: string;
  url?: string;
  linkLabel?: string;
}

interface LiveReviewFlowProps {
  activity?: MascotActivity;
  activityLines?: string[];
  completedWork?: CompletedMascotWork;
  activityStartedAt?: number;
  label?: string;
  cancelledActivity?: MascotActivity;
  cancellationSerial?: number;
  latestMessage?: Pick<ChatMessage, 'sender' | 'text' | 'meta'>;
  errorMessage?: string;
  contextKey: string;
}

function formatTime(timestamp: number): string {
  const date = new Date(timestamp);
  return [date.getHours(), date.getMinutes(), date.getSeconds()]
    .map((part) => String(part).padStart(2, '0'))
    .join(':');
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

function parseLogMessage(raw: string): ParsedLogMessage {
  const match = raw.match(/https?:\/\/[^\s<>"']+/i);
  if (!match) return { text: raw };
  const candidate = match[0].replace(/[).,;]+$/, '');
  try {
    const parsed = new URL(candidate);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return { text: raw };
    }
    const host = parsed.hostname.replace(/^www\./i, '');
    const pathPart = `${parsed.pathname === '/' ? '' : parsed.pathname}${parsed.search}`;
    const fullLabel = `${host}${pathPart}`;
    const linkLabel = fullLabel.length > 36 ? `${fullLabel.slice(0, 35)}…` : fullLabel;
    const text = raw
      .replace(match[0], '')
      .replace(/\s*[·-]\s*$/g, '')
      .replace(/^\s*[·-]\s*/g, '')
      .replace(/\s{2,}/g, ' ')
      .trim();
    return {
      text: text || linkLabel,
      url: parsed.href,
      linkLabel,
    };
  } catch {
    return { text: raw };
  }
}

export const LiveReviewFlow: React.FC<LiveReviewFlowProps> = ({
  activity,
  activityLines,
  completedWork,
  activityStartedAt,
  label,
  cancelledActivity,
  cancellationSerial = 0,
  latestMessage,
  errorMessage,
  contextKey,
}) => {
  const [entries, setEntries] = useState<FlowEntry[]>([]);
  const [completion, setCompletion] = useState<CompletionSummary | null>(null);
  const [expanded, setExpanded] = useState(false);
  const elapsedSeconds = useElapsedSeconds(activityStartedAt);
  const previousActivityRef = useRef<MascotActivity | undefined>(activity);
  const previousLinesRef = useRef<string[]>([]);
  const nextIdRef = useRef(0);
  const startCancellationSerialRef = useRef(cancellationSerial);
  const previousContextRef = useRef(contextKey);
  const lastActivityRef = useRef<MascotActivity | undefined>(activity);
  const activityOriginRef = useRef<CompletedMascotWork['origin']>(undefined);
  const startLabelRef = useRef<string>('');
  const lastTerminalStageRef = useRef<'취소' | '실패' | null>(null);
  const hydratedWorkIdRef = useRef<string | null>(null);
  const runStartedAtRef = useRef<number>(activityStartedAt ?? 0);
  const lastProgressAtRef = useRef<number>(Date.now());
  const rootRef = useRef<HTMLDivElement | null>(null);
  const logRef = useRef<HTMLOListElement | null>(null);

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

  const restoreCompletedWork = useCallback((work: CompletedMascotWork) => {
    const restored = buildRestoredFlow(work, latestMessage, () => nextIdRef.current++);
    hydratedWorkIdRef.current = work.workId;
    lastActivityRef.current = work.activity;
    activityOriginRef.current = work.origin;
    lastTerminalStageRef.current = restored.terminalStage;
    setEntries(restored.entries);
    setCompletion(restored.completion);
    setExpanded(restored.expanded);
  }, [latestMessage]);

  useEffect(() => {
    const contextChanged = previousContextRef.current !== contextKey;
    if (!contextChanged) {
      if (
        !activity &&
        completedWork &&
        hydratedWorkIdRef.current !== completedWork.workId &&
        entries.length === 0 &&
        !completion
      ) {
        restoreCompletedWork(completedWork);
      }
      return;
    }
    previousContextRef.current = contextKey;
    previousActivityRef.current = undefined;
    lastActivityRef.current = undefined;
    previousLinesRef.current = [];
    startLabelRef.current = '';
    lastTerminalStageRef.current = null;
    hydratedWorkIdRef.current = null;
    if (!activity && completedWork) {
      // Returning to a conversation restores its own title, time, and status
      // instead of borrowing another scope's completed lines.
      restoreCompletedWork(completedWork);
      return;
    }
    setEntries([]);
    setCompletion(null);
    setExpanded(false);
  }, [activity, completedWork, completion, contextKey, entries.length, restoreCompletedWork]);

  useEffect(() => {
    const previous = previousActivityRef.current;
    if (activity && activity !== previous) {
      previousLinesRef.current = [];
      lastActivityRef.current = activity;
      startCancellationSerialRef.current = cancellationSerial;
      runStartedAtRef.current = activityStartedAt ?? Date.now();
      lastProgressAtRef.current = Date.now();
      const startMessage = label || ACTIVITY_LABELS[activity];
      startLabelRef.current = startMessage;
      lastTerminalStageRef.current = null;
      setCompletion(null);
      setExpanded(false);
      setEntries(makeEntries([startMessage], activity));
    } else if (!activity && previous) {
      const now = Date.now();
      const completedCancelled =
        completedWork?.status === 'cancelled' &&
        completedWork.activity === previous &&
        (runStartedAtRef.current === 0 || completedWork.completedAt >= runStartedAtRef.current);
      const cancelled =
        completedCancelled ||
        (cancelledActivity === previous && cancellationSerial > startCancellationSerialRef.current);
      const isA4Writing = completedWork?.origin === 'a4_writing' || activityOriginRef.current === 'a4_writing';
      const failed =
        (previous === 'review' && Boolean(errorMessage?.trim())) ||
        (!isA4Writing && isFailedMessage(latestMessage));
      const trailingFresh = newMessagesSince(previousLinesRef.current, activityLines || []);
      previousLinesRef.current = activityLines || [];
      setEntries((current) => {
        const withTrailing =
          trailingFresh.length > 0
            ? [...current, ...makeEntries(trailingFresh, previous)].slice(-MAX_LOG_ENTRIES)
            : current;
        const settled = settleRunningEntries(withTrailing, cancelled || failed ? 'error' : 'success');
        if (cancelled) {
          const entry: FlowEntry = {
            id: nextIdRef.current++,
            at: now,
            stage: '취소',
            summary: '사용자가 작업을 중단했습니다.',
            tone: 'error',
          };
          setCompletion({ title: entry.stage, detail: entry.summary, at: now, tone: 'error' });
          return [...settled, entry].slice(-MAX_LOG_ENTRIES);
        }
        if (failed) {
          const entry: FlowEntry = {
            id: nextIdRef.current++,
            at: now,
            stage: '실패',
            summary: '요청을 완료하지 못했습니다.',
            tone: 'error',
          };
          setCompletion({ title: entry.stage, detail: entry.summary, at: now, tone: 'error' });
          return [...settled, entry].slice(-MAX_LOG_ENTRIES);
        }
        const localRuleRan = settled.some((entry) => entry.stage === '로컬 규칙');
        const baseStage = localRuleRan ? '로컬 규칙' : ACTIVITY_LABELS[previous];
        const lastMeaningful = [...settled]
          .reverse()
          .find((entry) => entry.summary.trim() && entry.summary.trim() !== startLabelRef.current)
          ?.summary;
        setCompletion({
          title: `${baseStage} 완료`,
          detail: lastMeaningful || COMPLETION_DETAILS[previous],
          at: now,
          tone: 'success',
        });
        return settled;
      });
      if (cancelled || failed) {
        lastTerminalStageRef.current = cancelled ? '취소' : '실패';
        setExpanded(true);
      }
    }
    previousActivityRef.current = activity;
  }, [activity, activityLines, activityStartedAt, cancellationSerial, cancelledActivity, completedWork, errorMessage, label, latestMessage]);

  useEffect(() => {
    const incoming = activityLines || [];
    if (!activity) {
      previousLinesRef.current = incoming;
      return;
    }
    const fresh = newMessagesSince(previousLinesRef.current, incoming);
    previousLinesRef.current = incoming;
    if (fresh.length === 0) return;
    lastProgressAtRef.current = Date.now();
    setEntries((previous) => [...previous, ...makeEntries(fresh, activity)].slice(-MAX_LOG_ENTRIES));
  }, [activity, activityLines]);

  useEffect(() => {
    if (
      activity ||
      !cancelledActivity ||
      cancellationSerial <= startCancellationSerialRef.current ||
      lastTerminalStageRef.current === '취소'
    ) return;
    lastTerminalStageRef.current = '취소';
    const now = Date.now();
    setEntries((current) => {
      const settled = settleRunningEntries(current, 'error');
      const last = settled[settled.length - 1];
      if (last?.stage === '취소') return settled;
      const entry: FlowEntry = {
        id: nextIdRef.current++,
        at: now,
        stage: '취소',
        summary: '사용자가 작업을 중단했습니다.',
        tone: 'error',
      };
      setCompletion({ title: entry.stage, detail: entry.summary, at: now, tone: 'error' });
      return [...settled, entry].slice(-MAX_LOG_ENTRIES);
    });
    setExpanded(true);
  }, [activity, cancellationSerial, cancelledActivity]);

  useEffect(() => {
    const reviewFailed = lastActivityRef.current === 'review' && Boolean(errorMessage?.trim());
    const isA4Writing = completedWork?.origin === 'a4_writing' || activityOriginRef.current === 'a4_writing';
    const chatRequestFailed = !isA4Writing && isFailedMessage(latestMessage);
    if (
      activity ||
      (!reviewFailed && !chatRequestFailed) ||
      lastTerminalStageRef.current === '실패'
    ) return;
    lastTerminalStageRef.current = '실패';
    const now = Date.now();
    setEntries((current) => {
      const settled = settleRunningEntries(current, 'error');
      const last = settled[settled.length - 1];
      if (last?.stage === '실패') return settled;
      const entry: FlowEntry = {
        id: nextIdRef.current++,
        at: now,
        stage: '실패',
        summary: '요청을 완료하지 못했습니다.',
        tone: 'error',
      };
      setCompletion({ title: entry.stage, detail: entry.summary, at: now, tone: 'error' });
      return [...settled, entry].slice(-MAX_LOG_ENTRIES);
    });
    setExpanded(true);
  }, [activity, completedWork, errorMessage, latestMessage]);

  useEffect(() => {
    if (!expanded) return;
    const list = logRef.current;
    if (list) list.scrollTop = list.scrollHeight;
  }, [expanded, entries]);

  useEffect(() => {
    if (!expanded) return;
    const onPointerDown = (event: MouseEvent) => {
      if (rootRef.current && event.target instanceof Node && !rootRef.current.contains(event.target)) {
        setExpanded(false);
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.isComposing || event.key !== 'Escape') return;
      setExpanded(false);
    };
    document.addEventListener('mousedown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [expanded]);

  const flowBody = (recent: boolean) => {
    const latest = entries[entries.length - 1];
    if (!latest && !completion) return null;
    const activeTone: FlowTone = recent && completion ? completion.tone : (latest?.tone ?? 'running');
    const titleText = recent && completion ? completion.title : (latest?.stage ?? 'AI 요청');
    const rawDetail = recent && completion ? completion.detail : (latest?.summary ?? '');
    const parsedDetail = parseLogMessage(rawDetail);
    const baseDetail = parsedDetail.url ? `${parsedDetail.text} (${parsedDetail.linkLabel})` : parsedDetail.text;
    let detailText = baseDetail;
    if (!recent && elapsedSeconds >= 30) {
      const idleSec = Math.floor((Date.now() - lastProgressAtRef.current) / 1000);
      const waitCause =
        latest?.stage === '문헌 조회' || /문헌|웹\s*검색|PubMed|OpenFDA|DailyMed|식약처/.test(baseDetail)
          ? '외부 의학 문헌 응답 대기 중'
          : entries.length <= 1 || /연결|첫 응답 대기|확인 중/.test(baseDetail)
            ? '첫 응답 대기 중(모델 지연 또는 긴 입력 처리)'
            : idleSec >= 20
              ? '추가 응답 대기 중'
              : '응답 생성 진행 중';
      detailText = `${baseDetail} · ${waitCause} · 필요하면 작업을 중단할 수 있습니다.`;
    }
    const metaText = !recent && activityStartedAt !== undefined
      ? formatElapsed(elapsedSeconds)
      : formatTime((recent && completion ? completion.at : latest?.at) ?? Date.now());

    return (
      <div className={`live-review-flow__wrap is-${activeTone}`} ref={rootRef}>
        {expanded && entries.length > 0 && (
          <div className="live-review-flow__drawer" role="region" aria-label="작업 상세 로그">
            <div className="live-review-flow__drawer-head">
              <div className="live-review-flow__drawer-title">
                <span>{recent ? '작업 로그' : '진행 로그'}</span>
                <span className="live-review-flow__drawer-count">{entries.length}</span>
              </div>
              <button
                type="button"
                className="live-review-flow__drawer-close"
                aria-label="작업 로그 닫기"
                onClick={() => setExpanded(false)}
              >
                ✕
              </button>
            </div>
            <ol className="live-review-flow__log" ref={logRef}>
              {entries.map((entry) => {
                const parsed = parseLogMessage(entry.summary);
                return (
                  <li className={`live-review-flow__log-item is-${entry.tone}`} key={entry.id}>
                    <div className="live-review-flow__log-top">
                      <span className="live-review-flow__log-stage">{entry.stage}</span>
                      <time dateTime={new Date(entry.at).toISOString()}>{formatTime(entry.at)}</time>
                    </div>
                    <div className="live-review-flow__log-text">{parsed.text || entry.summary}</div>
                    {parsed.url && (
                      <a
                        className="live-review-flow__link"
                        href={parsed.url}
                        target="_blank"
                        rel="noopener noreferrer"
                        title={parsed.url}
                      >
                        {parsed.linkLabel} ↗
                      </a>
                    )}
                  </li>
                );
              })}
            </ol>
          </div>
        )}
        <button
          type="button"
          className="live-review-flow__trigger"
          aria-expanded={expanded}
          onClick={() => setExpanded((prev) => !prev)}
        >
          <span className="live-review-flow__head">
            <span className="live-review-flow__title">{titleText}</span>
            <span className="live-review-flow__meta">
              {metaText}
              <span className={`live-review-flow__chevron${expanded ? ' is-open' : ''}`} aria-hidden="true">▾</span>
            </span>
          </span>
          <span className="live-review-flow__detail" title={detailText}>
            {detailText}
          </span>
        </button>
      </div>
    );
  };

  if (!activity) {
    return (
      <>
        <div className="chat-mascot-status" role="status" />
        {(entries.length > 0 || completion) && (
          <section
            className={`live-review-flow live-review-flow--recent is-${completion?.tone ?? entries[entries.length - 1]?.tone ?? 'success'}`}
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
