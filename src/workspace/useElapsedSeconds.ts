import { useEffect, useState } from 'react';

function elapsedSecondsSince(startedAt?: number): number {
  if (startedAt === undefined) return 0;
  return Math.max(0, Math.floor((Date.now() - startedAt) / 1000));
}

export function useElapsedSeconds(startedAt?: number): number {
  const [elapsedSeconds, setElapsedSeconds] = useState(() => elapsedSecondsSince(startedAt));
  useEffect(() => {
    setElapsedSeconds(elapsedSecondsSince(startedAt));
    if (startedAt === undefined) return;
    const timer = setInterval(() => setElapsedSeconds(elapsedSecondsSince(startedAt)), 1000);
    return () => clearInterval(timer);
  }, [startedAt]);
  return elapsedSeconds;
}
