import { isKeptValue, type KaersField } from '../utils/kaersValues';
import { CTCAE_V6_GENERAL_GRADES } from '../constants/ctcaeGuideline';
import type { AdrCase } from '../types/adr';
import { isPlaceholderText } from './adrUpdate';

export const CLAUSE_SPLIT_RE = /[\n\r;。；]+|\.(?!\d)/;

export const CTCAE_GRADE_DEFS: Array<{ grade: number; label: string; definition: string }> =
  CTCAE_V6_GENERAL_GRADES.map(({ grade, label, definition }) => ({ grade, label, definition }));

export const SAE_CRITERIA_LABELS: string[] = [
  '① 사망 또는 생명 위협',
  '② 입원 또는 입원기간 연장',
  '③ 지속적·중대한 장애 또는 기능저하',
  '④ 선천적 기형 또는 이상',
  '⑤ 기타 의학적으로 중요한 상태',
];

const optionOnly = (field: KaersField, value?: string) => (isKeptValue(field, value) ? '' : value || '');

export interface CaseSummaryContext {
  suspectNames: string;
  adrNames: string;
  concomNames: string;
  concomNote: string;
  firstAction: string;
  rechallengeText: string;
  outcomeText: string;
  adrActionText: string;
  evidenceSources: string;
}

export function extractCaseContext(c?: AdrCase): CaseSummaryContext {
  if (!c) {
    return {
      suspectNames: '의심약물',
      adrNames: '이상반응',
      concomNames: '',
      concomNote: '',
      firstAction: '',
      rechallengeText: '',
      outcomeText: '',
      adrActionText: '',
      evidenceSources: '',
    };
  }
  const realSuspects = c.suspectRows.filter((s) => !isPlaceholderText(s.drug));
  const realAdrs = c.adrRows.filter((a) => !isPlaceholderText(a.term));
  const realConcoms = c.concomRows.filter((x) => !isPlaceholderText(x.drug));
  return {
    suspectNames: realSuspects.map((s) => s.drug.split('(')[0].trim()).join(', ') || c.suspectedDrug || '의심약물',
    adrNames: realAdrs.map((a) => a.term).join(', ') || '이상반응',
    concomNames: realConcoms.map((x) => x.drug.split('(')[0].trim()).join(', '),
    concomNote: realConcoms.map((x) => x.note).filter(Boolean).join('; '),
    // 규칙 계산의 문항 설명에는 선택지로 읽히지 않는 문구를 끼워 넣지 않는다.
    firstAction: optionOnly('action', realSuspects[0]?.action),
    rechallengeText: optionOnly('rechallenge', realSuspects[0]?.rechallenge),
    outcomeText: realAdrs.map((a) => optionOnly('outcome', a.outcome)).filter(Boolean).join(', '),
    adrActionText: realAdrs.map((a) => a.action).filter(Boolean).join(', '),
    evidenceSources: (() => {
      const norm = (value: string) => (value || '')
        .normalize('NFKC')
        .toLowerCase()
        .replace(/\([^)]*\)/g, ' ')
        .replace(/\b\d+(?:\.\d+)?\s*(?:mg|mcg|ug|g|ml|l|iu|units?|%)\b/gi, ' ')
        .replace(/\b(?:tab|tabs|cap|caps|inj|syr|iv|po|sc|im|er|sr|xr|cr|dr|la|forte|semi|jr)\b/gi, ' ')
        .replace(/[^0-9a-z가-힣]+/g, '');
      const suspectKeys = realSuspects.map((s) => norm(s.drug)).filter(Boolean);
      const matching = c.evidence.filter((e) => {
        const key = norm(e.drug);
        return Boolean(key) && suspectKeys.some((suspect) => suspect.includes(key) || key.includes(suspect));
      });
      return matching.map((e) => e.sourceLabel.replace(/\s*↗$/, '')).join(' · ');
    })(),
  };
}
