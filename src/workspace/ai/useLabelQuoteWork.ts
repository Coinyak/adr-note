import { useEffect, useRef } from 'react';
import { fillLabelQuotes, type LabelQuotePickOptions } from './labelQuotePick';

/** 리뷰 뒤에 도는 근거 문장 찾기를 한 번에 하나만 돌린다. 새 리뷰를 시작하거나 화면을 닫으면 멈춘다. */
export function useLabelQuoteWork() {
  const work = useRef<AbortController | null>(null);
  const stop = () => work.current?.abort();
  useEffect(() => () => work.current?.abort(), []);
  const start = (opts: Omit<LabelQuotePickOptions, 'signal'>) => {
    stop();
    work.current = new AbortController();
    void fillLabelQuotes({ ...opts, signal: work.current.signal });
  };
  return { start, stop };
}
