import { MEDDRA_EQUIVALENT_GROUPS } from '../domain/meddraSynonyms';

/** 공백 차이를 같은 표기로 비교하기 위한 키. */
export const normalizeMeddraLexical = (value: string) => value.normalize('NFKC').replace(/\s+/g, ' ').trim().toLowerCase();

/** 공백 차이(`호중구감소증` ↔ `호중구 감소증`)를 같은 표기로 비교하기 위한 키. */
export const compactMeddraKey = (value: string) => value.normalize('NFKC').replace(/\s+/g, '').trim().toLowerCase();

export function foldMeddraSpelling(value: string): string {
  return compactMeddraKey(value).replace(/ae/g, 'e').replace(/oe/g, 'e');
}

export function aliasNegatedInClause(alias: string, clause: string): boolean {
  const escaped = alias.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s*');
  if (!escaped) return false;
  return (
    new RegExp(`${escaped}[^.\\n,;]{0,8}(?:없|아닌|아니|제외|배제|부정|소실)`).test(clause) ||
    new RegExp(`(?:no|without|absence\\s+of)\\s+${escaped}\\b`, 'i').test(clause)
  );
}

export function aliasAppearsInTerm(alias: string, term: string): boolean {
  const trimmed = alias.trim();
  if (!trimmed) return false;
  const clauses = term.split(/[\n\r.;,。；，]+/).map((s) => s.trim()).filter(Boolean);
  for (const clause of clauses) {
    if (aliasNegatedInClause(trimmed, clause)) continue;
    // 영문 약어는 단어 경계에서만 인정해 `myxedema`를 `edema`로 오인하지 않는다.
    if (/^[a-z][a-z\s-]*$/i.test(trimmed)) {
      const pattern = trimmed
        .replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
        .replace(/\s+/g, '\\s+');
      if (new RegExp(`(^|[^a-z])${pattern}(?=$|[^a-z])`, 'i').test(normalizeMeddraLexical(clause))) return true;
    } else if (compactMeddraKey(clause).includes(compactMeddraKey(trimmed))) {
      return true;
    }
  }
  return false;
}

export function equivalentMeddraKeys(term: string): Set<string> {
  const keys = new Set<string>([compactMeddraKey(term)]);
  for (const group of MEDDRA_EQUIVALENT_GROUPS) {
    if (!group.some((alias) => aliasAppearsInTerm(alias, term))) continue;
    for (const alias of group) keys.add(compactMeddraKey(alias));
  }
  return keys;
}
