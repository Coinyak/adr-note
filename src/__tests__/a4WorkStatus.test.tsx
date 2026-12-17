import { readFileSync } from 'node:fs';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, test } from 'vitest';
import { A4WorkStatus } from '../components/a4/A4WorkStatus';

const reviewCss = readFileSync('src/styles/review.css', 'utf8');

afterEach(() => cleanup());

describe('A4WorkStatus dynamic island', () => {
  test('uses a high-contrast indigo waiting badge inside the borderless glass island', () => {
    const waitingRule = reviewCss.match(/\.a4-work-waiting\s*\{([^}]*)\}/)?.[1] ?? '';
    const islandRule = reviewCss.match(/\.a4-work-status\s*\{([^}]*)\}/)?.[1] ?? '';
    expect(waitingRule).toContain('background: #3c398e');
    expect(waitingRule).toContain('color: #ffffff');
    expect(islandRule).toContain('border: 0');
    expect(islandRule).toContain('backdrop-filter: blur(22px) saturate(160%)');
  });

  test('shows the waiting badge, elapsed chip, model and prism shimmer inside one island', () => {
    const { container } = render(
      <A4WorkStatus
        status={{
          activity: 'review',
          startedAt: Date.now() - 5000,
          model: '합성 모델',
          effort: 'low',
          message: '문헌 근거를 확인하는 중',
        }}
        auraActive
      />,
    );
    const island = container.querySelector('.a4-work-status');
    expect(island).toHaveClass('is-aura-active');
    expect(island).toHaveAttribute('role', 'status');
    expect(screen.getByText('AI 리뷰')).toBeInTheDocument();
    expect(screen.getByText('응답 대기 중...')).toHaveClass('a4-work-waiting');
    expect(screen.getByText(/5초|6초/)).toHaveClass('a4-work-elapsed');
    expect(screen.getByText('합성 모델 · 추론 low')).toHaveClass('a4-work-model');
    expect(screen.getByText('문헌 근거를 확인하는 중')).toHaveClass('a4-work-message');
    expect(container.querySelector('.a4-work-dot')).not.toBeNull();
    const shimmer = container.querySelector('.a4-work-shimmer');
    expect(shimmer).not.toBeNull();
    expect(shimmer).toHaveAttribute('aria-hidden', 'true');
  });
});
