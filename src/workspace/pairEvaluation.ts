import { applyScopedAnswers } from './clarificationApply';
import { evaluateCausalitySafe } from '../services/tauriBridge';
import type { AdrCase, PairEval, PolicyMode } from '../types/adr';
import { isPlaceholderText } from '../utils/casePlaceholder';
import {
  buildDefaultKorItems,
  buildDefaultNaranjoItems,
  deriveClinicalFactsForPair,
  enrichChecklistItems,
  evaluateFactsLocalFallback,
} from '../utils/evalChecklist';

/**
 * 이상반응 각 행을 대응 의심약과 짝지어 쌍별 등급을 계산한다.
 * AI가 준 등급이 있으면 그 값으로 덮되, 중대성·결과는 항상 adrRows의 값을 써서
 * 표·타임라인·채팅·검토의견이 한 값으로 일치하게 한다.
 */
export function drugNameMatches(name: string, query: string): boolean {
  const value = name.toLowerCase();
  const needle = query.trim().toLowerCase();
  if (!needle) return false;
  let index = value.indexOf(needle);
  while (index >= 0) {
    const before = value[index - 1] || '';
    const after = value[index + needle.length] || '';
    if (!/[\p{L}\p{N}]/u.test(before) && !/[\p{L}\p{N}]/u.test(after)) return true;
    index = value.indexOf(needle, index + 1);
  }
  return false;
}

export async function buildPairEvalsForCase(
  c: AdrCase,
  policy: PolicyMode,
  prevPairs?: PairEval[]
): Promise<PairEval[]> {
  const rows = c.adrRows.filter((r) => !isPlaceholderText(r.term));
  if (rows.length === 0) return [];
  const suspects = c.suspectRows.filter((s) => !isPlaceholderText(s.drug));
  const prevList = prevPairs || [];
  const out: PairEval[] = [];
  for (let i = 0; i < rows.length; i += 1) {
    const adr = rows[i];
    const termPairs = prevList.filter((p) => p.term.trim() === adr.term.trim());
    for (const candidate of termPairs.length ? termPairs : [undefined]) {
      const pairDrug = candidate?.drug.trim().toLowerCase();
      const drugs = [...suspects, ...c.concomRows.map((row) => ({ ...row, meddraCode: '', rechallenge: '', lot: '' }))];
      const exact = pairDrug ? drugs.filter((s) => s.drug.trim().toLowerCase() === pairDrug) : [];
      const matches = pairDrug && exact.length === 0 ? drugs.filter((s) => drugNameMatches(s.drug, pairDrug)) : exact;
      const matchedSuspect = matches.length === 1 ? matches[0] : undefined;
      const suspect = matchedSuspect ?? (!pairDrug && suspects.length === 1 ? suspects[0] : null);
      const scopedQuestions = (c.editQuestionItems || []).filter(q => q.targetDrug?.trim().toLowerCase() === suspect?.drug.trim().toLowerCase() && q.targetAdr?.trim().toLowerCase() === adr.term.trim().toLowerCase());
      const aiPair = (pairDrug && !matchedSuspect) || scopedQuestions.length ? undefined : candidate;
      const facts = applyScopedAnswers(c, suspect?.drug || '', adr.term, deriveClinicalFactsForPair(c, adr, suspect));
      const sliceCase: AdrCase = {
        ...c,
        suspectRows: suspect ? [suspect] : [],
        adrRows: [adr],
      };
      const remoteEval = await evaluateCausalitySafe(facts, policy).catch(() => null);
      const computed = remoteEval
        ? {
            who: remoteEval.whoGrade,
            kor: `${remoteEval.korScore}점 (${remoteEval.korGrade})`,
            naranjo: `${remoteEval.naranjoScore}점 (${remoteEval.naranjoGrade})`,
            ctcae: remoteEval.ctcaeSummary,
            korItems: remoteEval.korItems?.length
              ? enrichChecklistItems(remoteEval.korItems, 'kor')
              : buildDefaultKorItems(facts, sliceCase),
            naranjoItems: remoteEval.naranjoItems?.length
              ? enrichChecklistItems(remoteEval.naranjoItems, 'naranjo')
              : buildDefaultNaranjoItems(facts, sliceCase),
          }
        : evaluateFactsLocalFallback(facts, policy, sliceCase);
      out.push({
        id: `pair_${i}_${out.length}_${adr.term}`,
        term: adr.term,
        drug: suspect?.drug.trim() || '',
        who: suspect ? (aiPair?.who || computed.who) : '미평가',
        kor: suspect ? (aiPair?.kor || computed.kor) : '미평가',
        naranjo: suspect ? (aiPair?.naranjo || computed.naranjo) : '미평가',
        ctcae: aiPair?.ctcae || computed.ctcae,
        sae: adr.sae,
        outcome: adr.outcome,
        source: aiPair && Boolean(aiPair.who || aiPair.kor || aiPair.naranjo || aiPair.ctcae) ? 'ai' : 'rule',
        korItems: aiPair?.korItems?.length ? aiPair.korItems : aiPair?.kor || !suspect ? undefined : computed.korItems,
        naranjoItems: aiPair?.naranjoItems?.length ? aiPair.naranjoItems : aiPair?.naranjo || !suspect ? undefined : computed.naranjoItems,
      });
    }
  }
  return out;
}
