export function scheduleTimeout(callback: () => void, delayMs: number): ReturnType<typeof setTimeout> {
  return setTimeout(callback, delayMs);
}

export function scheduleFrame(callback: FrameRequestCallback): number {
  return requestAnimationFrame(callback);
}

export function startInterval(callback: () => void, delayMs: number): ReturnType<typeof setInterval> {
  return setInterval(callback, delayMs);
}

export function delay(delayMs: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, delayMs);
  });
}
