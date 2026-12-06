import { describe, expect, test, vi } from 'vitest';
import { delay } from '../utils/timing';

describe('delay', () => {
  test('중단 신호가 오면 남은 대기 시간을 기다리지 않고 즉시 끝난다', async () => {
    vi.useFakeTimers();
    try {
      const controller = new AbortController();
      let settled = false;
      const pending = delay(700, controller.signal).then(() => { settled = true; });
      await vi.advanceTimersByTimeAsync(0);
      expect(settled).toBe(false);
      controller.abort();
      await vi.advanceTimersByTimeAsync(0);
      await pending;
      expect(settled).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  test('중단 신호가 없으면 지정한 시간 뒤에 끝난다', async () => {
    vi.useFakeTimers();
    try {
      let settled = false;
      const pending = delay(700).then(() => { settled = true; });
      await vi.advanceTimersByTimeAsync(699);
      expect(settled).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      await pending;
      expect(settled).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });
});
