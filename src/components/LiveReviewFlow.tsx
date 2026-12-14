import React, { useCallback, useEffect, useRef, useState } from 'react';
import type { ChatMessage } from '../types/adr';
import type { MascotActivity } from './Mascot';
import type { CompletedMascotWork } from '../workspace/ai/useMascotWorkState';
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

interface CompletionSummary {
  title: string;
  detail: string;
  at: number;
  tone: Exclude<FlowTone, 'running'>;
}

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

const MAX_LOG_ENTRIES = 40;

const ACTIVITY_LABELS: Record<MascotActivity, string> = {
  answer: 'AI 요청',
  draft: 'AI 작성',
  edit: 'AI 첨삭',
  review: 'AI 요청',
};

const COMPLETION_DETAILS: Record<MascotActivity, string> = {
  answer: '답변을 정리했어요',
  draft: '초안을 정리했어요',
  edit: '첨삭 제안을 정리했어요',
  review: '검토 결과를 정리했어요',
};

function formatTime(timestamp: number): string {
  const date = new Date(timestamp);
  return [date.getHours(), date.getMinutes(), date.getSeconds()]
    .map((part) => String(part).padStart(2, '0'))
    .join(':');
}

function stageFor(message: string, activity: MascotActivity): string {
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

function toneFor(message: string): FlowTone {
  if (/(실패|오류)/.test(message)) return 'error';
  if (/(완료|수신|결과|발견|매핑|0건)/.test(message)) return 'success';
  return 'running';
}

function isFailedMessage(message?: Pick<ChatMessage, 'sender' | 'text' | 'meta'>): boolean {
  if (!message || message.sender !== 'ai') return false;
  return /(AI 연결 오류|AI 호출에 실패했습니다|AI 리뷰에 실패했습니다|형식 오류|작업을 중단했습니다)/.test(
    `${message.meta} ${message.text}`,
  );
}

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
  const startLabelRef = useRef<string>('');
  const lastTerminalStageRef = useRef<'취소' | '실패' | null>(null);
  const hydratedWorkIdRef = useRef<string | null>(null);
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
    const cancelled = work.status === 'cancelled';
    const failed = work.status === 'failed' || isFailedMessage(latestMessage);
    const tone: FlowTone = cancelled || failed ? 'error' : 'success';
    const restored = work.lines.map((summary) => ({
      id: nextIdRef.current++,
      at: work.completedAt,
      stage: stageFor(summary, work.activity),
      summary,
      tone: toneFor(summary),
    }));
    if (cancelled || failed) {
      restored.push({
        id: nextIdRef.current++,
        at: work.completedAt,
        stage: cancelled ? '취소' : '실패',
        summary: cancelled ? '사용자가 작업을 중단했습니다.' : '요청을 완료하지 못했습니다.',
        tone: 'error',
      });
    }
    hydratedWorkIdRef.current = work.workId;
    lastActivityRef.current = work.activity;
    lastTerminalStageRef.current = cancelled ? '취소' : failed ? '실패' : null;
    setEntries(settleRunningEntries(restored.slice(-MAX_LOG_ENTRIES), tone === 'error' ? 'error' : 'success'));
    const lastMeaningful = [...work.lines].reverse().find((line) => line.trim());
    setCompletion({
      title: cancelled ? '취소' : failed ? '실패' : `${ACTIVITY_LABELS[work.activity]} 완료`,
      detail: cancelled
        ? '사용자가 작업을 중단했습니다.'
        : failed
          ? '요청을 완료하지 못했습니다.'
          : lastMeaningful || COMPLETION_DETAILS[work.activity],
      at: work.completedAt,
      tone,
    });
    setExpanded(cancelled || failed);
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
      const startMessage = label || ACTIVITY_LABELS[activity];
      startLabelRef.current = startMessage;
      lastTerminalStageRef.current = null;
      setCompletion(null);
      setExpanded(false);
      setEntries(makeEntries([startMessage], activity));
    } else if (!activity && previous) {
      const now = Date.now();
      const cancelled =
        cancelledActivity === previous && cancellationSerial > startCancellationSerialRef.current;
      const failed =
        (previous === 'review' && Boolean(errorMessage?.trim())) || isFailedMessage(latestMessage);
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
  }, [activity, activityLines, cancellationSerial, cancelledActivity, errorMessage, label, latestMessage]);

  useEffect(() => {
    const incoming = activityLines || [];
    if (!activity) {
      previousLinesRef.current = incoming;
      return;
    }
    const fresh = newMessagesSince(previousLinesRef.current, incoming);
    previousLinesRef.current = incoming;
    if (fresh.length === 0) return;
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
    if (
      activity ||
      (!reviewFailed && !isFailedMessage(latestMessage)) ||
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
  }, [activity, errorMessage, latestMessage]);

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
    const detailText =
      !recent && elapsedSeconds >= 30
        ? `${baseDetail} · 필요하면 작업을 중단할 수 있습니다.`
        : baseDetail;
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
