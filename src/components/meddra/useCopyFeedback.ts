import { useCallback, useEffect, useRef, useState } from 'react';
import { delay } from '../../utils/timing';

const COPY_SUCCESS_RESET_MS = 1600;
const COPY_ERROR_RESET_MS = 3200;

export interface CopyFeedbackState {
  copiedKey: string | null;
  errorMessage: string;
  statusMessage: string;
  copy: (key: string, text: string, options?: { successMessage?: string }) => Promise<void>;
  clearStatus: () => void;
}

/** Handles clipboard writes with per-button success check state and short failure feedback. */
export function useCopyFeedback(): CopyFeedbackState {
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState('');
  const [statusMessage, setStatusMessage] = useState('');
  const tokenRef = useRef(0);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      tokenRef.current += 1;
    };
  }, []);

  const copy = useCallback(async (key: string, text: string, options?: { successMessage?: string }) => {
    const token = ++tokenRef.current;
    try {
      if (typeof navigator === 'undefined' || !navigator.clipboard?.writeText) {
        throw new Error('clipboard unavailable');
      }
      await navigator.clipboard.writeText(text);
      if (!mountedRef.current) return;
      setCopiedKey(key);
      setErrorMessage('');
      setStatusMessage(options?.successMessage ?? '');
      void delay(COPY_SUCCESS_RESET_MS).then(() => {
        if (mountedRef.current && tokenRef.current === token) setCopiedKey(null);
      });
    } catch {
      if (!mountedRef.current) return;
      setCopiedKey(null);
      setErrorMessage('복사에 실패했습니다.');
      setStatusMessage('');
      void delay(COPY_ERROR_RESET_MS).then(() => {
        if (mountedRef.current && tokenRef.current === token) setErrorMessage('');
      });
    }
  }, []);

  const clearStatus = useCallback(() => {
    setStatusMessage('');
  }, []);

  return { copiedKey, errorMessage, statusMessage, copy, clearStatus };
}
