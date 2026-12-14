import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, expect, test } from 'vitest';
import { LiveReviewFlow } from '../components/LiveReviewFlow';
import type { MascotActivity } from '../components/Mascot';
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

test('취소 또는 실패 시 상세 로그가 자동으로 펼쳐지고 사용자가 닫으면 유지된다', () => {
  const baseProps = {
    activityStartedAt: Date.now(),
    label: '보고서 작업 중…',
    latestMessage: undefined,
    errorMessage: undefined,
    contextKey: 'thread_synthetic',
  };
  const { container, rerender } = render(
    <LiveReviewFlow
      {...baseProps}
      activity={'draft' as MascotActivity}
      activityLines={['AI 응답을 기다리는 중']}
      cancelledActivity={undefined}
      cancellationSerial={0}
    />,
  );
  expect(container.querySelector('.live-review-flow__wrap.is-running')).toBeInTheDocument();
  expect(container.querySelectorAll('ol, li')).toHaveLength(0);

  rerender(
    <LiveReviewFlow
      {...baseProps}
      activity={undefined}
      activityLines={[]}
      cancelledActivity={'draft' as MascotActivity}
      cancellationSerial={1}
    />,
  );

  expect(container.querySelector('.live-review-flow__wrap.is-running')).toBeNull();
  expect(container.querySelector('.live-review-flow__wrap.is-error')).toBeInTheDocument();
  const region = screen.getByRole('region', { name: '최근 리뷰 흐름' });
  expect(region).toHaveTextContent('취소');
  expect(region).toHaveTextContent('사용자가 작업을 중단했습니다.');
  const autoDrawer = screen.getByRole('region', { name: '작업 상세 로그' });
  expect(autoDrawer).toHaveTextContent('취소');
  expect(autoDrawer).toHaveTextContent('사용자가 작업을 중단했습니다.');

  fireEvent.click(within(autoDrawer).getByRole('button', { name: '작업 로그 닫기' }));
  expect(screen.queryByRole('region', { name: '작업 상세 로그' })).not.toBeInTheDocument();

  rerender(
    <LiveReviewFlow
      {...baseProps}
      activity={undefined}
      activityLines={[]}
      cancelledActivity={'draft' as MascotActivity}
      cancellationSerial={1}
    />,
  );
  expect(screen.queryByRole('region', { name: '작업 상세 로그' })).not.toBeInTheDocument();
});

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

test('기본 카드는 스크롤 없이 최신 활동만 2줄로 보여주고 클릭하면 상세 로그와 링크를 펼친다', () => {
  const baseProps = {
    activityStartedAt: Date.now(),
    label: '첨삭 중…',
    latestMessage: undefined,
    errorMessage: undefined,
    contextKey: 'thread_latest_only',
  };
  const { container, rerender } = render(
    <LiveReviewFlow
      {...baseProps}
      activity={'edit' as MascotActivity}
      activityLines={[
        '근거 링크 · OpenFDA (naproxen) ↗ · https://api.fda.gov/drug/label.json?search=id:test',
        '표현을 점검하는 중',
      ]}
      cancelledActivity={undefined}
      cancellationSerial={0}
    />,
  );

  const live = screen.getByRole('status', { name: '실시간 리뷰 흐름' });
  expect(live).toHaveTextContent('표현을 점검하는 중');
  expect(live).not.toHaveTextContent('OpenFDA');
  expect(live.querySelectorAll('ol, li')).toHaveLength(0);
  expect(container.querySelector('.live-review-flow__pulse')).toBeNull();

  const trigger = within(live).getByRole('button', { expanded: false });
  fireEvent.click(trigger);
  expect(trigger).toHaveAttribute('aria-expanded', 'true');

  const drawer = screen.getByRole('region', { name: '작업 상세 로그' });
  expect(drawer).toHaveTextContent('근거 링크');
  expect(drawer).toHaveTextContent('표현을 점검하는 중');
  const link = within(drawer).getByRole('link');
  expect(link).toHaveAttribute('href', 'https://api.fda.gov/drug/label.json?search=id:test');
  expect(link).toHaveAttribute('target', '_blank');
  expect(link).toHaveAttribute('rel', 'noopener noreferrer');

  fireEvent.keyDown(document, { key: 'Escape' });
  expect(screen.queryByRole('region', { name: '작업 상세 로그' })).not.toBeInTheDocument();

  rerender(
    <LiveReviewFlow
      {...baseProps}
      activity={undefined}
      activityLines={[]}
      cancelledActivity={undefined}
      cancellationSerial={0}
    />,
  );

  const region = screen.getByRole('region', { name: '최근 리뷰 흐름' });
  expect(region).toHaveTextContent('AI 첨삭 완료');
  expect(region).toHaveTextContent('표현을 점검하는 중');
  expect(region).not.toHaveTextContent('작업을 완료했습니다.');
  expect(region.querySelectorAll('ol, li')).toHaveLength(0);
  expect(container.querySelector('.live-review-flow__pulse')).toBeNull();

  fireEvent.click(within(region).getByRole('button', { expanded: false }));
  const completedDrawer = screen.getByRole('region', { name: '작업 상세 로그' });
  expect(completedDrawer).toHaveTextContent('OpenFDA (naproxen)');
  expect(completedDrawer).toHaveTextContent('표현을 점검하는 중');
});
