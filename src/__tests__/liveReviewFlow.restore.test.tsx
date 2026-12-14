import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, expect, test } from 'vitest';
import { LiveReviewFlow } from '../components/LiveReviewFlow';
import type { CompletedMascotWork } from '../workspace/ai/useMascotWorkState';

afterEach(cleanup);

function completedWork(overrides: Partial<CompletedMascotWork> = {}): CompletedMascotWork {
  return {
    workId: 'work_synthetic',
    activity: 'answer',
    lines: [],
    seq: 1,
    startedAt: Date.now() - 2000,
    completedAt: Date.now(),
    status: 'success',
    threadId: 'thread_a',
    caseId: 'case_synthetic',
    ...overrides,
  };
}

test('returns to a completed conversation with its own title, time, and status', () => {
  const baseProps = {
    activityStartedAt: undefined,
    label: undefined,
    latestMessage: undefined,
    errorMessage: undefined,
  };
  const workA = completedWork({
    workId: 'work_a',
    lines: [
      '검토 결과를 정리했어요',
      '근거 링크 · OpenFDA (naproxen) ↗ · https://api.fda.gov/drug/label.json?search=id=thread_a',
    ],
    threadId: 'thread_a',
  });
  const workB = completedWork({
    workId: 'work_b',
    seq: 2,
    lines: [],
    threadId: 'thread_b',
    completedAt: Date.now() + 1000,
  });

  const { container, rerender } = render(
    <LiveReviewFlow
      {...baseProps}
      contextKey="thread_a"
      activity={undefined}
      activityLines={workA.lines}
      completedWork={workA}
      cancelledActivity={undefined}
      cancellationSerial={0}
    />,
  );
  const regionA = screen.getByRole('region', { name: '최근 리뷰 흐름' });
  expect(regionA).toHaveTextContent('AI 요청 완료');
  expect(regionA).toHaveTextContent('OpenFDA (naproxen)');

  rerender(
    <LiveReviewFlow
      {...baseProps}
      contextKey="thread_b"
      activity={undefined}
      activityLines={workB.lines}
      completedWork={workB}
      cancelledActivity={undefined}
      cancellationSerial={0}
    />,
  );
  const regionB = screen.getByRole('region', { name: '최근 리뷰 흐름' });
  expect(regionB).toHaveTextContent('답변을 정리했어요');
  expect(regionB).not.toHaveTextContent('OpenFDA (naproxen)');

  rerender(
    <LiveReviewFlow
      {...baseProps}
      contextKey="thread_a"
      activity={undefined}
      activityLines={workA.lines}
      completedWork={workA}
      cancelledActivity={undefined}
      cancellationSerial={0}
    />,
  );
  const restored = screen.getByRole('region', { name: '최근 리뷰 흐름' });
  expect(restored).toHaveTextContent('OpenFDA (naproxen)');
  fireEvent.click(within(restored).getByRole('button', { expanded: false }));
  expect(screen.getByRole('region', { name: '작업 상세 로그' })).toHaveTextContent('OpenFDA (naproxen)');
  expect(container.querySelector('.live-review-flow__wrap.is-error')).toBeNull();
});

test('a manually closed restored log does not reopen for the same completed work', () => {
  const work = completedWork({
    workId: 'work_manual_close',
    lines: ['근거 링크 · OpenFDA (naproxen) ↗ · https://api.fda.gov/drug/label.json?search=id=manual'],
  });
  const props = {
    activityStartedAt: undefined,
    label: undefined,
    latestMessage: undefined,
    errorMessage: undefined,
    contextKey: 'thread_manual_close',
    activity: undefined,
    activityLines: work.lines,
    completedWork: work,
    cancelledActivity: undefined,
    cancellationSerial: 0,
  };
  const { rerender } = render(<LiveReviewFlow {...props} />);
  const region = screen.getByRole('region', { name: '최근 리뷰 흐름' });
  fireEvent.click(within(region).getByRole('button', { expanded: false }));
  const drawer = screen.getByRole('region', { name: '작업 상세 로그' });
  fireEvent.click(within(drawer).getByRole('button', { name: '작업 로그 닫기' }));
  expect(screen.queryByRole('region', { name: '작업 상세 로그' })).not.toBeInTheDocument();

  rerender(<LiveReviewFlow {...props} />);
  expect(screen.queryByRole('region', { name: '작업 상세 로그' })).not.toBeInTheDocument();
});

test('a restored cancelled work auto-expands and can be closed with Escape', () => {
  const work = completedWork({
    workId: 'work_cancelled',
    status: 'cancelled',
    lines: ['첫 진행 줄'],
    threadId: 'thread_cancelled',
  });
  render(
    <LiveReviewFlow
      activityStartedAt={undefined}
      label={undefined}
      latestMessage={undefined}
      errorMessage={undefined}
      contextKey="thread_cancelled"
      activity={undefined}
      activityLines={work.lines}
      completedWork={work}
      cancelledActivity={undefined}
      cancellationSerial={0}
    />,
  );
  const region = screen.getByRole('region', { name: '최근 리뷰 흐름' });
  expect(region).toHaveTextContent('취소');
  const drawer = screen.getByRole('region', { name: '작업 상세 로그' });
  expect(drawer).toHaveTextContent('사용자가 작업을 중단했습니다.');
  fireEvent.keyDown(document, { key: 'Escape' });
  expect(screen.queryByRole('region', { name: '작업 상세 로그' })).not.toBeInTheDocument();
});
