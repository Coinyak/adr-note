import { extractMeddraCodes } from '../domain/chatActions';
import { getMeddraStatusSafe, searchMeddraSafe, type MeddraSearchHit, type MeddraStatus } from '../services/tauri/meddra';

type MeddraSearcher = (query: string) => Promise<MeddraSearchHit[] | null>;

/**
 * Builds verified local MedDRA lookup context to inject into LLM prompts for analytical
 * MedDRA questions so the model cites local DB codes instead of guessing or searching the web.
 */
export interface MeddraReplyCodeCheck {
  code: string;
  found: boolean;
  term?: string;
  dbUnavailable?: boolean;
}

/**
 * AI 응답에 등장한 모든 8자리 MedDRA 코드(`10xxxxxx`)를 로컬 SQLite에서
 * 사후 검증한다. 모델이 만든 코드를 그대로 신뢰하지 않기 위한 읽기 전용 검사다.
 */
export async function verifyMeddraCodesInReply(
  text: string,
  signal?: AbortSignal,
  deps: { status?: MeddraStatus | null; search?: MeddraSearcher } = {},
): Promise<MeddraReplyCodeCheck[]> {
  const codes = extractMeddraCodes(text);
  if (codes.length === 0 || signal?.aborted) return [];
  const status = deps.status !== undefined
    ? deps.status
    : await getMeddraStatusSafe().catch(() => null);
  if (!status || status.totalCount === 0) {
    return codes.map((code) => ({ code, found: false, dbUnavailable: true }));
  }
  const search = deps.search ?? searchMeddraSafe;
  const checks = await Promise.all(
    codes.map(async (code) => {
      if (signal?.aborted) return null;
      const hits = await search(code).catch(() => null);
      const hit = (hits ?? []).find((row) => row.code === code);
      return hit ? { code, found: true, term: hit.term } : { code, found: false };
    }),
  );
  return checks.filter((check): check is MeddraReplyCodeCheck => check !== null);
}

/** 확인되지 않은 코드가 있을 때만 짧은 검증 안내를 반환한다. */
export function formatMeddraVerificationNote(checks: MeddraReplyCodeCheck[]): string {
  const invalid = checks.filter((check) => !check.found);
  if (invalid.length === 0) return '';
  if (invalid.every((check) => check.dbUnavailable)) {
    return `MedDRA 코드 확인: 로컬 MedDRA DB가 연결·임포트되지 않아 코드 ${invalid
      .map((check) => check.code)
      .join(', ')}의 공식 등재 여부를 검증하지 못했습니다.`;
  }
  return `MedDRA 코드 확인: 로컬 DB에서 확인되지 않은 코드 ${invalid.length}건 — ${invalid
    .map((check) => check.code)
    .join(', ')}. 코드를 다시 확인하세요.`;
}

/** Appends a local SQLite verification note when a reply cites unknown MedDRA codes. */
export async function verifyChatMeddraReply(replyText: string, signal?: AbortSignal): Promise<string> {
  if (!replyText.trim()) return replyText;
  const checks = await verifyMeddraCodesInReply(replyText, signal).catch(() => []);
  const note = formatMeddraVerificationNote(checks);
  return note ? `${replyText}\n\n${note}` : replyText;
}
