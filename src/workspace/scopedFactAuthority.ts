import type { AdrCase, SuspectRow } from '../types/adr';
import type { ClinicalFactsPayload } from '../services/tauri/clinical';
import {
  buildFactBundle,
  deriveAuthoritativeTemporalEvidence,
  NO_ANSWER_OVERRIDES,
  type DerivedFactBundle,
} from '../domain/clinicalFactAuthority';
import {
  cleanDateValue,
  deriveClinicalFacts,
  deriveClinicalFactsForPair,
  deriveRechallengeRecurred,
  selectPairScopedDetail,
} from '../domain/temporalFacts';
import { combineDateAndClock, hasClockToken } from '../domain/temporalCompare';
import { isPlaceholderText } from '../utils/casePlaceholder';
import { resolveScopedAnswerOverrides } from './clarificationApply';

export const EMPTY_AUTHORITATIVE_FACTS: ClinicalFactsPayload = {
  temporalOk: null,
  temporalState: 'missing_supplementable',
  dechallengeImproved: null,
  discontinuationImproved: null,
  priorExposureAdr: null,
  concomCanExplain: null,
  nonDrugExplain: null,
  labelStatus: 'unknown',
  rechallengeRecurred: null,
  specificTestPositive: null,
  placeboRecurred: null,
  toxicLevelDetected: null,
  doseDependent: null,
  objectiveEvidence: false,
  delayedAfterStop: false,
  firstDoseIrr: false,
  ctcaeGrade: 0,
  saeHospitalization: false,
  saeMedicallyImportant: false,
};

/**
 * 이상반응·의심약 쌍 1건에 대해 규칙용 전체 사실(`facts`),
 * AI 보호 경로용 표·답변·잠금 사실(`authoritativeFacts`), 출처(`sources`)를 함께 도출한다.
 */
export function derivePairFactsWithSources(
  c: AdrCase,
  adr: { term: string; startDate: string; startTime?: string; timeNote?: string; sae: string; outcome: string },
  suspect: Pick<SuspectRow, 'drug' | 'startDate' | 'startTime' | 'action' | 'rechallenge'> | null,
  lockedSpecificTestPositive = false,
): DerivedFactBundle {
  const pairDetail = selectPairScopedDetail(c, adr.term, suspect?.drug);
  const baseFullFacts = deriveClinicalFactsForPair(c, adr, suspect);
  const startS = combineDateAndClock(cleanDateValue(suspect?.startDate), suspect?.startTime, 'admin');
  const startA = combineDateAndClock(cleanDateValue(adr.startDate), adr.startTime || adr.timeNote, 'onset');
  const tableTemporal = deriveAuthoritativeTemporalEvidence(
    startS ? [startS] : [],
    startA ? [startA] : [],
    pairDetail,
    {
      drug: suspect?.drug,
      term: adr.term,
      structuredClockBlocked: hasClockToken(suspect?.startTime) || hasClockToken(adr.startTime || adr.timeNote),
    },
  );
  const overrides = resolveScopedAnswerOverrides(c, suspect?.drug || '', adr.term);
  return buildFactBundle({
    baseFullFacts,
    tableTemporal,
    overrides,
    lockedSpecificTestPositive,
  });
}

/**
 * 사례 단위(단문/장문 V5 등)에서 규칙용 전체 사실과 AI 보호용 사실을 함께 도출한다.
 * 단일 쌍 사례는 쌍별 평가·KAERS와 같은 경로(`derivePairFactsWithSources`)를 탄다.
 * 소유 쌍이 특정되지 않은 다중 약물·이상반응 사례는 날짜 교차곱이나 첫 의심약으로 자동 차단하지 않고,
 * 모든 쌍이 일관되게 역전(또는 모든 의심약 재투여 결과가 일치)일 때만 권위 사실로 확정한다.
 */
export function deriveCaseFactsWithSources(
  c: AdrCase,
  lockedSpecificTestPositive = false,
): DerivedFactBundle | null {
  const realSuspects = c.suspectRows.filter((s) => !isPlaceholderText(s.drug));
  const realAdrs = c.adrRows.filter((a) => !isPlaceholderText(a.term));
  if (realSuspects.length === 0 && realAdrs.length === 0) return null;
  if (realAdrs.length === 1 && realSuspects.length <= 1) {
    return derivePairFactsWithSources(c, realAdrs[0], realSuspects[0] ?? null, lockedSpecificTestPositive);
  }
  const baseFullFacts = deriveClinicalFacts(c);
  if (!baseFullFacts) return null;
  const allPairsReversed =
    realSuspects.length > 0
    && realAdrs.length > 0
    && realSuspects.every((s) => {
      const startS = combineDateAndClock(cleanDateValue(s.startDate), s.startTime, 'admin');
      return realAdrs.every((a) => {
        const startA = combineDateAndClock(cleanDateValue(a.startDate), (a as { startTime?: string }).startTime || a.timeNote, 'onset');
        const pairDetail = selectPairScopedDetail(c, a.term, s.drug);
        return deriveAuthoritativeTemporalEvidence(
          startS ? [startS] : [],
          startA ? [startA] : [],
          pairDetail,
          {
            drug: s.drug,
            term: a.term,
            structuredClockBlocked: hasClockToken(s.startTime) || hasClockToken((a as { startTime?: string }).startTime || a.timeNote),
          },
        ).temporalOk === false;
      });
    });
  const tableTemporal = allPairsReversed
    ? { temporalOk: false as const, temporalState: 'contradictory' as const }
    : { temporalOk: null, temporalState: 'missing_supplementable' as const };
  const rechallengeValues = realSuspects.map((s) => deriveRechallengeRecurred(s.rechallenge));
  const sharedRechallenge = rechallengeValues.length > 0 && rechallengeValues.every((v) => v === true)
    ? true
    : rechallengeValues.length > 0 && rechallengeValues.every((v) => v === false)
      ? false
      : null;
  return buildFactBundle({
    baseFullFacts,
    tableTemporal,
    overrides: NO_ANSWER_OVERRIDES,
    lockedSpecificTestPositive,
    authOverrides: {
      rechallengeRecurred: sharedRechallenge,
      specificTestPositive: lockedSpecificTestPositive ? true : null,
    },
  });
}
