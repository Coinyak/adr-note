/**
 * AI의 WHO-UMC 등급에 붙이는 확인 안내. 등급은 어떤 경우에도 바꾸지 않는다.
 * 약사가 안내에 지치지 않도록 쌍마다 가장 강한 이유 하나만 알리고, 앱이 못 찾은 것만으로는 알리지 않는다.
 */
import type { ClinicalFactsPayload } from '../services/tauri/clinical';
import type { FactAnswerOverrides } from './clinicalFactAuthority';
import { extractWhoKey } from './evalChecklistOpinion';

export function whoGradeNotice(params: {
  aiWho: string;
  /** 표 날짜·평가자 답변으로 확인한 사실. */
  facts: Pick<ClinicalFactsPayload, 'temporalOk' | 'temporalState' | 'dechallengeImproved' | 'discontinuationImproved' | 'concomCanExplain' | 'nonDrugExplain'>;
  overrides: Pick<FactAnswerOverrides, 'rechallenge' | 'doseReduction'>;
  continued: boolean;
  hasRecoveryEvidence: boolean;
  /** 표의 결과 칸이 미회복이다. */
  notRecovered?: boolean;
}): string {
  const { aiWho, facts, overrides, continued, hasRecoveryEvidence, notRecovered } = params;
  const grade = extractWhoKey(aiWho);
  if (grade !== 'Certain' && grade !== 'Probable' && grade !== 'Possible') return '';
  const line = (reason: string) => `AI 등급 ${grade} 확인: ${reason}`;
  if (facts.temporalOk === false || facts.temporalState === 'contradictory') return line('투약 전에 이상반응이 시작된 기록');
  if (grade === 'Possible') return '';
  if (facts.dechallengeImproved === false) {
    const reason = facts.discontinuationImproved === false
      ? '평가자 답변은 중단 후 호전 없음'
      : overrides.doseReduction === 'no'
        ? '평가자 답변은 감량 후 호전 없음'
        : '평가자 답변은 감량·중단 후 호전 없음';
    return line(reason);
  }
  if (facts.concomCanExplain === true || facts.nonDrugExplain === true) return line('평가자 답변은 다른 원인 있음');
  if (grade === 'Certain' && overrides.rechallenge === 'no') return line('평가자 답변은 재투여 후 재발 없음');
  if (facts.dechallengeImproved === true) return '';
  if (continued) return line('의심약을 계속 투여한 기록');
  if (notRecovered) return line('표 결과가 미회복');
  return hasRecoveryEvidence ? '' : line('중단 후 경과를 알 수 없음');
}
