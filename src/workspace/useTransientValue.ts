import { useCallback, useEffect, useRef, useState } from 'react';

export function useTransientValue<T>(initial: T | null, durationMs: number): [T | null, (value: T | null) => void] {
  const [value, setValue] = useState<T | null>(initial);
  const timerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const clear = useCallback(() => {
    if (timerRef.current !== undefined) {
      clearTimeout(timerRef.current);
      timerRef.current = undefined;
    }
  }, []);
  useEffect(() => clear, [clear]);
  const set = useCallback((next: T | null) => {
    clear();
    setValue(next);
    if (next !== null) {
      timerRef.current = setTimeout(() => {
        setValue(null);
        timerRef.current = undefined;
      }, durationMs);
    }
  }, [clear, durationMs]);
  return [value, set];
}
