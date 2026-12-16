import { getMeddraStatusSafe, searchMeddraSafe } from '../../services/tauri/meddra';
import type { MeddraDictionarySnapshot } from '../../domain/verification/types';

const LLT_CODE_RE = /^\d{8}$/;

/** 로컬 MedDRA 사전이 준비된 경우에만 검증용 스냅샷을 만든다(미탑재 환경은 undefined). */
export async function collectMeddraDictionaryForRows(
  rows: ReadonlyArray<{ meddra?: string; meddraCode?: string }>,
): Promise<MeddraDictionarySnapshot | undefined> {
  const codes = Array.from(new Set(
    rows
      .flatMap((row) => [row.meddra, row.meddraCode])
      .map((code) => (code ?? '').trim())
      .filter((code) => LLT_CODE_RE.test(code)),
  ));
  if (codes.length === 0) return undefined;
  try {
    const status = await getMeddraStatusSafe();
    if (!status || status.totalCount === 0) return undefined;
    const entries: Array<{ code: string; term?: string; currency?: string }> = [];
    const failedCodes: string[] = [];
    let queried = false;
    for (const code of codes) {
      try {
        const hits = await searchMeddraSafe(code);
        if (hits === null) {
          failedCodes.push(code);
          continue;
        }
        queried = true;
        for (const hit of hits) {
          if (hit.code === code) entries.push({ code: hit.code, term: hit.term, currency: hit.currency });
        }
      } catch {
        failedCodes.push(code);
      }
    }
    if (!queried) return undefined;
    return failedCodes.length > 0
      ? { loaded: true, entries, failedCodes }
      : { loaded: true, entries };
  } catch {
    return undefined;
  }
}
