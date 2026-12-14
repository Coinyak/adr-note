import type { AdrCase } from '../types/adr';
import { extractMeddraCodes, extractMeddraLookupTerms } from '../domain/chatActions';
import { getMeddraStatusSafe, searchMeddraSafe } from '../services/tauri/meddra';
import { lookupMeddraItemForChat, type LocalMeddraChatDeps } from './meddraLookup';
import { formatBilingualMeddraLltWithPt } from './meddraFormat';

/**
 * Builds verified local MedDRA lookup context to inject into LLM prompts for analytical
 * MedDRA questions so the model cites local DB codes instead of guessing or searching the web.
 */
export async function buildMeddraPromptContext(
  text: string,
  curCase: AdrCase,
  signal?: AbortSignal,
  deps: LocalMeddraChatDeps = {},
): Promise<string> {
  const getStatus = deps.getStatus ?? getMeddraStatusSafe;
  const search = deps.search ?? searchMeddraSafe;
  const status = await getStatus();
  if (!status) {
    return '[로컬 MedDRA DB 상태] 웹 미리보기 환경이라 로컬 MedDRA DB에 접근할 수 없습니다. 8자리 숫자를 임의로 생성하지 마세요.';
  }
  if (status.totalCount === 0) {
    return '[로컬 MedDRA DB 상태] 이 PC의 작업공간에 공식 MedDRA 파일(llt.asc)이 아직 임포트되지 않았습니다. 임의의 8자리 MedDRA 숫자 코드를 추측하지 말고 [참고자료 · 사전 → MedDRA]에서 임포트하도록 안내하세요.';
  }

  const collectRecentCodes = (): string[] => {
    if (!deps.recentMessages?.length) return [];
    const recentCodes: string[] = [];
    const seenCodes = new Set<string>();
    for (let i = deps.recentMessages.length - 1; i >= 0; i -= 1) {
      for (const code of extractMeddraCodes(deps.recentMessages[i].text)) {
        if (!seenCodes.has(code)) {
          seenCodes.add(code);
          recentCodes.push(code);
        }
      }
      if (recentCodes.length >= 6) break;
    }
    return recentCodes;
  };

  const explicitCodes = extractMeddraCodes(text);
  const extracted = extractMeddraLookupTerms(text, curCase);
  let queryTerms: string[] = [];
  if (explicitCodes.length > 0) {
    queryTerms = [...explicitCodes];
    if (!extracted.fromCurrentCase) {
      for (const term of extracted.terms) {
        if (!queryTerms.some((code) => term.includes(code))) {
          queryTerms.push(term);
        }
      }
    }
  } else if (!extracted.fromCurrentCase && extracted.terms.length > 0) {
    queryTerms = extracted.terms;
  } else if (deps.recentMessages?.length) {
    const recentCodes = collectRecentCodes();
    queryTerms = recentCodes.length > 0 ? recentCodes : extracted.terms;
  } else {
    queryTerms = extracted.terms;
  }
  queryTerms = queryTerms.slice(0, 10);
  if (queryTerms.length === 0) {
    return `[로컬 MedDRA DB 연결됨] 한국어 ${status.koCount.toLocaleString()}건 · 영문 ${status.enCount.toLocaleString()}건이 등록되어 있습니다. 조회 결과가 없는 8자리 숫자를 임의로 만들지 마세요.`;
  }

  let items = await Promise.all(
    queryTerms.map((term) => lookupMeddraItemForChat(term, search, signal)),
  );
  if (
    explicitCodes.length === 0 &&
    deps.recentMessages?.length &&
    items.every((item) => !item.exact && item.candidates.length === 0)
  ) {
    const recentCodes = collectRecentCodes();
    if (recentCodes.length > 0) {
      items = await Promise.all(
        recentCodes.map((code) => lookupMeddraItemForChat(code, search, signal)),
      );
    }
  }
  const lines = items.map((item) => {
    if (item.exact) {
      const altNote =
        item.candidates.length > 0
          ? ` | 다른 후보: ${item.candidates.map((c) => formatBilingualMeddraLltWithPt(c)).join(' · ')}`
          : '';
      return `- ${item.input}: ${formatBilingualMeddraLltWithPt(item.exact)}${altNote}`;
    }
    if (item.candidates.length > 0) {
      return `- ${item.input} (후보): ${item.candidates
        .map((c) => formatBilingualMeddraLltWithPt(c))
        .join(' · ')}`;
    }
    return `- ${item.input}: 로컬 DB 일치 항목 없음`;
  });

  return [
    `[로컬 MedDRA DB 조회 결과 (한국어 ${status.koCount.toLocaleString()}건 · 영문 ${status.enCount.toLocaleString()}건)]`,
    ...lines,
    '답변 시 공식 LLT 코드는 반드시 `한글 (코드번호) | 영문` 형식으로 표기하고, 다른 후보도 함께 안내하세요.',
    '위 결과에 [상위 PT: ...]가 표시된 코드는 해당 PT 아래의 LLT이므로 별도의 PT로 혼동하지 마세요.',
    '위 로컬 MedDRA DB 결과에 없는 8자리 숫자 코드를 임의로 생성하거나 웹 검색을 호출하지 마세요.',
  ].join('\n');
}
