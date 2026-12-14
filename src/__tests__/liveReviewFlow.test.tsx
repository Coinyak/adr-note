import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, test } from 'vitest';
import { LiveReviewFlow } from '../components/LiveReviewFlow';
import type { MascotActivity } from '../components/Mascot';

afterEach(cleanup);

test('취소 후에는 진행 중 항목을 남기지 않고 중단 문구로 마감한다', () => {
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
  expect(container.querySelectorAll('.live-review-flow__entry.is-running').length).toBeGreaterThan(0);

  rerender(
    <LiveReviewFlow
      {...baseProps}
      activity={undefined}
      activityLines={[]}
      cancelledActivity={'draft' as MascotActivity}
      cancellationSerial={1}
    />,
  );

  expect(container.querySelector('.live-review-flow__entry.is-running')).toBeNull();
  expect(container.querySelectorAll('.live-review-flow__entry.is-error').length).toBeGreaterThan(0);
  const region = screen.getByRole('region', { name: '최근 리뷰 흐름' });
  expect(region).toHaveTextContent('사용자가 작업을 중단했습니다.');
  const entries = region.querySelectorAll('.live-review-flow__entry');
  expect(entries[entries.length - 1]).toHaveTextContent('사용자가 작업을 중단했습니다.');
});

test('정상 완료 후에는 최근 흐름 헤더 없이 1줄 요약으로 접히고 클릭하면 상세 단계를 펼친다', () => {
  const baseProps = {
    activityStartedAt: Date.now(),
    label: '첨삭 중…',
    latestMessage: undefined,
    errorMessage: undefined,
    contextKey: 'thread_collapsed',
  };
  const { rerender } = render(
    <LiveReviewFlow
      {...baseProps}
      activity={'edit' as MascotActivity}
      activityLines={['표현을 점검하는 중']}
      cancelledActivity={undefined}
      cancellationSerial={0}
    />,
  );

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
  expect(region).not.toHaveTextContent('최근 흐름');
  const toggle = screen.getByRole('button', { expanded: false });
  expect(toggle).toHaveTextContent('작업을 완료했습니다.');
  expect(region.querySelectorAll('.live-review-flow__entry')).toHaveLength(0);

  fireEvent.click(toggle);
  expect(toggle).toHaveAttribute('aria-expanded', 'true');
  expect(region.querySelectorAll('.live-review-flow__entry').length).toBeGreaterThan(0);

  rerender(
    <LiveReviewFlow
      {...baseProps}
      activity={'edit' as MascotActivity}
      activityLines={['두 번째 첨삭 중']}
      cancelledActivity={undefined}
      cancellationSerial={0}
    />,
  );
  rerender(
    <LiveReviewFlow
      {...baseProps}
      activity={undefined}
      activityLines={[]}
      cancelledActivity={undefined}
      cancellationSerial={0}
    />,
  );
  expect(screen.getByRole('button', { expanded: false })).toBeInTheDocument();
});
