import type { ChatScope } from '../../types/adr';

/** Whether the prompt asks the write step to produce or refresh a report body. */
export function isWriteRequestPrompt(params: {
  scope: ChatScope;
  forceLongPasteWrite: boolean;
  prompt: string;
  text: string;
}): boolean {
  if (params.scope !== 'write') return false;
  return params.forceLongPasteWrite
    || params.prompt.length >= 300
    || /(?:보고서|상세내용|초안|작성|정리|EMR|경과기록|원문)/.test(params.text);
}

export function shouldRetryEmptyDetail(params: {
  scope: ChatScope;
  forceLongPasteWrite: boolean;
  prompt: string;
  text: string;
  detail: string;
}): boolean {
  return !params.detail.trim() && isWriteRequestPrompt(params);
}
