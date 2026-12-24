import type { PairEval } from '../types/adr';
import { extractWhoKey } from './evalChecklist';

const differs = (pe: PairEval) => Boolean(pe.aiWho && pe.ruleWho) && extractWhoKey(pe.aiWho!) !== extractWhoKey(pe.ruleWho!);

/** 이 쌍의 등급을 평가자가 확인해야 하는지. 평가자가 골랐으면 끝난 일이다. */
export const needsGradeCheck = (pe: PairEval) => Boolean(pe.gradeConflict) && !pe.whoLocked;

/** AI 등급 대신 규칙 등급을 표시하고 있는지. */
export const showsRuleGrade = (pe: PairEval) => needsGradeCheck(pe) && extractWhoKey(pe.who) !== extractWhoKey(pe.aiWho ?? '');

/** 쌍별 등급의 상태. 화면, 채팅, 표가 같은 말을 쓰도록 여기서만 정한다. */
export function gradeStatusLabel(pe: PairEval): string {
  if (pe.whoLocked) return '평가자 선택';
  if (!needsGradeCheck(pe)) return '';
  return showsRuleGrade(pe) ? '등급 확인 · 규칙 등급 표시' : '등급 확인';
}

/** AI 등급과 규칙 등급이 다르거나 평가자가 등급을 골랐으면 비교해서 보여 줄 내용이 있다. */
export const hasGradeChoice = (pe: PairEval) => Boolean(pe.whoLocked || pe.gradeConflict) || differs(pe);

/** 쌍마다 등급이 다를 때, 대표 등급이 어느 쌍의 것인지 알린다. */
export function representativeNote(who: string, pairs: readonly PairEval[] = []): string {
  if (new Set(pairs.map((pe) => `${pe.who}|${pe.kor}|${pe.naranjo}`)).size < 2) return '';
  const source = pairs.find((pe) => pe.who === who);
  return source ? `가장 높은 쌍(${[source.drug, source.term].filter(Boolean).join(' — ')}) 기준` : '';
}
