import { useEffect, useRef, useState, type RefObject } from 'react';
import { showMainWindow } from '../services/tauri/core';

/** Connects the chat composer's question prompt and native window visibility to startup state. */
export function useAppEffects(
  composerRef: RefObject<HTMLDivElement | null>,
  chatOpen: boolean,
  showPrismIntro: boolean,
  workspaceReady: boolean,
  workspaceLoadError: string | null,
) {
  const [pendingAskDoubt, setPendingAskDoubt] = useState<string | null>(null);
  useEffect(() => {
    if (!pendingAskDoubt) return;
    const composer = composerRef.current;
    if (!composer) return;
    composer.textContent = `"${pendingAskDoubt}" 확인해줘`;
    composer.focus();
    composer.dispatchEvent(new Event('input', { bubbles: true }));
    setPendingAskDoubt(null);
  }, [chatOpen, composerRef, pendingAskDoubt]);
  const revealedRef = useRef(false);
  useEffect(() => {
    if (revealedRef.current) return;
    if (workspaceReady || workspaceLoadError || !showPrismIntro) {
      revealedRef.current = true;
      void showMainWindow();
    }
  }, [workspaceReady, workspaceLoadError, showPrismIntro]);
  return setPendingAskDoubt;
}
