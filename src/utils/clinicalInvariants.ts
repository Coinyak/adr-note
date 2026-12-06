import type { AdrCase } from '../types/adr';
import {
  findCompoundStrengths,
  findDuplicateDosages,
  findSingleDosages,
  findUnanchoredSymptoms,
  hasImprovementPhrase,
  hasProbableClaim,
  hasProbableQualifier,
  hasUnknownRecoveryPhrase,
  normalizeDosageToken,
} from './clinicalInvariantRules.mjs';
import { comparePartialDates, isValidIsoDate } from './dateValidation';

export interface DosageInvariantResult {
  violations: string[];
  warnings: string[];
}

/** 텍스트에서 단일 용량과 슬래시 구분 복합제 함량 토큰을 정규화해 추출한다. */
export function extractDosageTokens(text: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];

  for (const compound of findCompoundStrengths(text)) {
    const norm = normalizeDosageToken(compound.raw);
    if (norm && !seen.has(norm)) {
      seen.add(norm);
      out.push(norm);
    }
  }
  for (const single of findSingleDosages(text)) {
    if (single.token && !seen.has(single.token)) {
      seen.add(single.token);
      out.push(single.token);
    }
  }
  return out;
}

/** 원문 대비 복합제 함량 변조·생략과 동일 약물 구간 내 용량 중복 표기를 검사한다. */
export function checkDosageInvariants(
  sourceText: string,
  outputText: string,
): DosageInvariantResult {
  const violations: string[] = [];
  const warnings: string[] = [];
  const src = sourceText.trim();
  const out = outputText.trim();
  if (!out) return { violations, warnings };

  if (src) {
    const srcCompounds = findCompoundStrengths(src).map((item) => item.core);
    const outCompounds = findCompoundStrengths(out);

    if (srcCompounds.length > 0 && outCompounds.length > 0) {
      const srcSet = new Set(srcCompounds);
      for (const item of outCompounds) {
        if (!srcSet.has(item.core)) {
          violations.push(
            `원문의 복합제 함량(${srcCompounds.join(', ')})과 다른 함량(${item.raw})이 출력되었습니다.`,
          );
        }
      }
    }

    const outCoreSet = new Set(outCompounds.map((item) => item.core));
    const warnedOmissions = new Set<string>();
    for (const core of srcCompounds) {
      if (!outCoreSet.has(core) && !warnedOmissions.has(core)) {
        warnedOmissions.add(core);
        warnings.push(`원문의 복합제 함량(${core})이 출력에서 생략되었습니다.`);
      }
    }
  }

  const warnedDuplicates = new Set<string>();
  for (const duplicate of findDuplicateDosages(out)) {
    const key = `${duplicate.kind}:${duplicate.token}`;
    if (warnedDuplicates.has(key)) continue;
    warnedDuplicates.add(key);
    warnings.push(
      duplicate.kind === 'compound'
        ? `동일 약물 표기 구간에 복합제 함량(${duplicate.token})이 중복 기재되었습니다.`
        : `동일 약물 표기 구간에 용량(${duplicate.token})이 중복 기재되었습니다.`,
    );
  }

  return { violations, warnings };
}

/** 검토의견 내 회복/감소 서술과 회복 불명 서술 모순 및 근거 없는 Probable 단정을 검사한다. */
export function checkRecoveryContradiction(
  opinion: string,
  dechallengeImproved?: boolean | null,
): string[] {
  const text = opinion.trim();
  if (!text) return [];
  const violations: string[] = [];

  if ((hasImprovementPhrase(text) || dechallengeImproved === true) && hasUnknownRecoveryPhrase(text)) {
    violations.push(
      '호전 또는 수치 감소 서술과 회복 여부 미상/확인 불가 서술이 한 검토의견에서 모순됩니다.',
    );
  }

  if (
    dechallengeImproved === null &&
    hasProbableClaim(text) &&
    !hasProbableQualifier(text)
  ) {
    violations.push(
      '중단 후 호전 여부가 미상인 상태에서 Probable(상당히 확실함)로 판정했습니다.',
    );
  }

  return violations;
}

/** 출력 텍스트에서 원문 및 허용 증상 목록에 근거가 없는 이상반응 증상이 추가되었는지 검사한다. */
export function checkUnanchoredSymptoms(
  sourceText: string,
  outputText: string,
  allowedSymptoms: string[] = [],
): string[] {
  return findUnanchoredSymptoms(sourceText, outputText, allowedSymptoms).map(
    (symptom) => `원문에 없는 증상('${symptom}')이 출력에 추가되었습니다.`,
  );
}

function isoDayDiff(startIso: string, endIso: string): number | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(startIso) || !/^\d{4}-\d{2}-\d{2}$/.test(endIso)) {
    return null;
  }
  if (!isValidIsoDate(startIso) || !isValidIsoDate(endIso)) return null;
  const s = Date.parse(`${startIso}T00:00:00Z`);
  const e = Date.parse(`${endIso}T00:00:00Z`);
  if (!Number.isFinite(s) || !Number.isFinite(e)) return null;
  return Math.round((e - s) / 86_400_000);
}

export const MAX_DETERMINISTIC_TEMPORAL_FACTS = 16;

/** 의심약 투약 시작일과 이상반응 발현일의 시간적 선후관계와 일수 차이를 결정론적으로 계산한다. */
export function buildDeterministicTemporalFacts(curCase: AdrCase): string[] {
  const facts: string[] = [];
  const seen = new Set<string>();
  const add = (fact: string) => {
    if (facts.length >= MAX_DETERMINISTIC_TEMPORAL_FACTS || seen.has(fact)) return;
    seen.add(fact);
    facts.push(fact);
  };
  for (const suspect of curCase.suspectRows) {
    if (facts.length >= MAX_DETERMINISTIC_TEMPORAL_FACTS) break;
    const drug = suspect.drug.trim();
    const drugStart = suspect.startDate.trim();
    if (!drug || !drugStart) continue;
    for (const adr of curCase.adrRows) {
      if (facts.length >= MAX_DETERMINISTIC_TEMPORAL_FACTS) break;
      const term = adr.term.trim();
      const adrStart = adr.startDate.trim();
      if (!term || !adrStart) continue;
      const cmp = comparePartialDates(drugStart, adrStart);
      if (cmp === null) continue;
      const diff = isoDayDiff(drugStart, adrStart);
      if (diff !== null) {
        if (diff > 0) {
          add(`- ${drug} → ${term}: 투약 시작 ${drugStart}, 발현 ${adrStart} (투약 후 발현, +${diff}일)`);
        } else if (diff === 0) {
          add(`- ${drug} → ${term}: 투약 시작 ${drugStart}, 발현 ${adrStart} (투약 당일 발현, 0일)`);
        } else {
          add(`- ${drug} → ${term}: 투약 시작 ${drugStart}, 발현 ${adrStart} (투약 전 발현 · 시간 역전 주의, ${diff}일)`);
        }
      } else if (cmp <= 0) {
        add(`- ${drug} → ${term}: 투약 시작 ${drugStart}, 발현 ${adrStart} (투약 후 또는 동일 시기 발현)`);
      } else {
        add(`- ${drug} → ${term}: 투약 시작 ${drugStart}, 발현 ${adrStart} (투약 전 발현 · 시간 역전 주의)`);
      }
    }
  }
  return facts;
}
