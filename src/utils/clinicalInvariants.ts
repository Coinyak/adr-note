import type { AdrCase, CausalityChecklistItem } from '../types/adr';
import { hasChecklistSelfContradiction } from '../domain/causalityScoring';
import {
  compoundStrengthMatches,
  findCompoundPairingViolations,
  findCompoundStrengths,
  findDuplicateDosages,
  findRecoveryContradictions,
  findSingleDosages,
  findUnanchoredSymptoms,
  hasProbableClaim,
  hasProbableQualifier,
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
    const srcCompounds = findCompoundStrengths(src);
    const outCompounds = findCompoundStrengths(out);

    if (srcCompounds.length > 0 && outCompounds.length > 0) {
      for (const item of outCompounds) {
        if (!srcCompounds.some((srcItem) => compoundStrengthMatches(srcItem, item))) {
          violations.push(
            `원문의 복합제 함량(${srcCompounds.map((srcItem) => srcItem.raw).join(', ')})과 다른 함량(${item.raw})이 출력되었습니다.`,
          );
        }
      }
      violations.push(...findCompoundPairingViolations(src, out));
    }

    const warnedOmissions = new Set<string>();
    for (const item of srcCompounds) {
      if (
        !outCompounds.some((outItem) => compoundStrengthMatches(item, outItem)) &&
        !warnedOmissions.has(item.raw)
      ) {
        warnedOmissions.add(item.raw);
        warnings.push(`원문의 복합제 함량(${item.raw})이 출력에서 생략되었습니다.`);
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

const WHO_GRADE_RANK: Record<string, number> = {
  Unassessable: 0,
  Unlikely: 1,
  Conditional: 2,
  Possible: 3,
  Probable: 4,
  Certain: 5,
};

function whoGradeKey(value: string): string | null {
  const match = (value || '').match(/(Certain|Probable|Possible|Unlikely|Conditional|Unassessable)/i);
  if (!match) return null;
  const key = match[1].toLowerCase();
  return Object.keys(WHO_GRADE_RANK).find((candidate) => candidate.toLowerCase() === key) ?? null;
}

export interface CausalityGuardFacts {
  temporalOk?: boolean | null;
  temporalState?: import('../services/tauri/clinical').TemporalEvidenceState;
  dechallengeImproved?: boolean | null;
  concomCanExplain?: boolean | null;
  nonDrugExplain?: boolean | null;
  rechallengeRecurred?: boolean | null;
  specificTestPositive?: boolean | null;
  hasRecoveryEvidence?: boolean;
  /** 약을 줄이거나 끊지 않고 계속 썼다. 회복했어도 중단 후 호전은 아니다. */
  continued?: boolean;
  aiKorItems?: CausalityChecklistItem[];
}

function temporalGuardReason(facts: CausalityGuardFacts): string {
  switch (facts.temporalState) {
    case 'plausible_window_only':
      return '시간적 선후관계 미확인(발현일 미기재·투약 후 경과 창만 확인)';
    case 'missing_supplementable':
      return '시간적 선후관계 미확인(발현일·투약일 보완 가능)';
    case 'missing_unverifiable':
      return '시간적 선후관계 미확인(기록 부족)';
    case 'contradictory':
      return '시간적 선후관계 모순';
    default:
      return '시간적 선후관계 미확인';
  }
}

export interface AiCausalityUpgradeDecision {
  /** 확인된 사실과 어긋나 규칙 등급을 쓴다. */
  blocked: boolean;
  /** 막지는 않지만 앱이 확인하지 못한 기준. */
  unconfirmed?: string;
  message?: string;
}

export interface AiCausalityUpgradeOptions {
  /** 비교 안내에 표시할 규칙 전용 등급(생략 시 localWho 사용). */
  ruleWhoForDisplay?: string;
  /** 자유서술 단서에서 감지된 비차단 불일치 안내. */
  advisoryConflicts?: readonly string[];
  /** 전체 사실에서 시간관계가 충돌 없이 확인된 경우 불필요한 시간 미상 안내만 생략한다(차단에는 미사용). */
  temporalConfirmedInFullFacts?: boolean;
}

/**
 * AI가 제시한 WHO 등급을 공식 기준과 대조한다.
 * 확인된 사실(시간 역전, 호전 없음, 대체 원인, AI 자신의 문항)과 어긋날 때만 막는다.
 * 앱이 찾지 못한 것(미상)이나 자유서술 단서는 틀렸다는 근거가 아니다. AI 등급을 남기고 안내만 더한다.
 */
export function assessAiCausalityUpgrade(
  localWho: string,
  aiWho: string,
  facts: CausalityGuardFacts,
  options?: AiCausalityUpgradeOptions,
): AiCausalityUpgradeDecision {
  const localGrade = whoGradeKey(localWho);
  const aiGrade = whoGradeKey(aiWho);
  if (!localGrade || !aiGrade) return { blocked: false };
  const displayRuleGrade = whoGradeKey(options?.ruleWhoForDisplay ?? '') || localGrade;
  const advisory = (options?.advisoryConflicts ?? []).filter(Boolean);
  const buildAdvisory = (unknowns: readonly string[]): AiCausalityUpgradeDecision => {
    if (unknowns.length === 0 && advisory.length > 0) {
      return { blocked: false, message: advisory.join(' · ') };
    }
    const parts: string[] = [];
    if (unknowns.length > 0) parts.push(`앱이 확인하지 못한 기준: ${unknowns.join(' · ')}`);
    if (advisory.length > 0) parts.push(advisory.join(' · '));
    return {
      blocked: false,
      ...(unknowns.length > 0 ? { unconfirmed: unknowns.join(' · ') } : {}),
      message: `AI 등급(${aiGrade})을 유지했습니다. ${parts.join('. ')}. 규칙 계산: ${displayRuleGrade}.`,
    };
  };
  const aiRank = WHO_GRADE_RANK[aiGrade];
  const blockWith = (reason: string): AiCausalityUpgradeDecision => ({
    blocked: true,
    message: localGrade === aiGrade
      ? `AI 등급(${aiGrade})과 AI의 문항 판단이 서로 맞지 않습니다(${reason}). 문항별 근거를 확인해 주세요.`
      : `AI 등급(${aiGrade})이 확인된 사실이나 공식 기준과 맞지 않아(${reason}) 규칙 등급(${localGrade})을 표시합니다.`,
  });

  if (aiGrade === 'Certain' && facts.rechallengeRecurred !== true && facts.specificTestPositive !== true) {
    return blockWith('재투여 양성 또는 결정적 특이검사 미확인');
  }
  const contradictory = facts.temporalState === 'contradictory' || facts.temporalOk === false;
  if (contradictory && aiGrade !== 'Unlikely') return blockWith('시간적 선후관계 모순');
  if (facts.temporalState === 'missing_unverifiable' && aiGrade !== 'Unassessable') {
    return blockWith(temporalGuardReason({ ...facts, temporalState: 'missing_unverifiable' }));
  }
  if (aiRank < WHO_GRADE_RANK.Probable) {
    return advisory.length > 0 ? buildAdvisory([]) : { blocked: false };
  }

  const conflicts: string[] = [];
  if (facts.dechallengeImproved === false) conflicts.push('중단 후 호전 없음');
  if (facts.concomCanExplain === true) conflicts.push('병용약으로 설명 가능');
  if (facts.nonDrugExplain === true) conflicts.push('비약물 대체 원인 존재');
  const selfContradiction = hasChecklistSelfContradiction(aiWho, facts.aiKorItems);
  if (selfContradiction) conflicts.push(selfContradiction);
  const unknowns: string[] = [];
  if (facts.temporalOk !== true && !options?.temporalConfirmedInFullFacts) {
    unknowns.push(temporalGuardReason(facts));
  }
  if (facts.dechallengeImproved == null && facts.continued) unknowns.push('중단 후 호전(계속 투여함)');
  else if (facts.dechallengeImproved == null && !facts.hasRecoveryEvidence) unknowns.push('중단 후 호전 여부 미상');
  if (conflicts.length > 0) return blockWith([...unknowns, ...conflicts].join(' · '));
  if (unknowns.length === 0 && advisory.length === 0) return { blocked: false };
  return buildAdvisory(unknowns);
}

const STOP_IMPROVEMENT_RE =
  /(?:중단|중지|감량|보류|변경|교체)\s*후[^.\n]{0,40}(?:호전|회복|소실|완화|감소|정상화)/g;
const UNCERTAIN_RECOVERY_RE = /(?:여부|미상|불명|확인되지|알\s*수\s*없|배제할\s*수\s*없)/;
const LAB_VALUE_RE =
  /(?<![A-Za-z0-9_가-힣])(CK|AST|ALT|ANC|creatinine|크레아티닌)\s*(?:수치)?\s*(?:가|이|은|는)?\s*(\d+(?:\.\d+)?)/gi;

function sourceHasAnalyte(source: string, sourceCompact: string, analyteLower: string): boolean {
  switch (analyteLower) {
    case 'ck':
      return /(?<![a-z0-9_])(?:ck|cpk)(?![a-z0-9_])/i.test(source);
    case 'ast':
      return /(?<![a-z0-9_])(?:ast|got)(?![a-z0-9_])/i.test(source);
    case 'alt':
      return /(?<![a-z0-9_])(?:alt|gpt)(?![a-z0-9_])/i.test(source);
    case 'anc':
      return /(?<![a-z0-9_])anc(?![a-z0-9_])/i.test(source);
    case 'creatinine':
    case '크레아티닌':
      return /(?<![a-z0-9_])(?:creatinine|scr|cr)(?![a-z0-9_])|크레아티닌/i.test(source);
    default:
      return sourceCompact.includes(analyteLower);
  }
}

/**
 * 검토의견이 원문·표에 없는 중단 후 회복 경과나 검사 수치를 만들어 썼는지 검사한다.
 * 회복 여부가 확인된 경우(dechallengeImproved === true)에는 정상 호전 서술을 막지 않는다.
 */
export function checkUnverifiedClinicalClaims(
  sourceText: string,
  opinion: string,
  dechallengeImproved?: boolean | null,
): string[] {
  const text = (opinion || '').trim();
  const source = (sourceText || '').trim();
  if (!text) return [];
  const warnings: string[] = [];

  if (dechallengeImproved !== true) {
    for (const match of text.matchAll(STOP_IMPROVEMENT_RE)) {
      const start = match.index ?? 0;
      const sentence = text.slice(Math.max(0, start - 40), start + match[0].length + 40);
      if (UNCERTAIN_RECOVERY_RE.test(sentence)) continue;
      warnings.push('중단·변경 후 호전/회복 서술은 원문·표에서 확인된 근거가 없습니다.');
      break;
    }
  }

  const sourceCompact = source.replace(/[,\s]/g, '').toLowerCase();
  const reported = new Set<string>();
  for (const match of text.matchAll(LAB_VALUE_RE)) {
    const analyte = match[1].toLowerCase();
    const value = match[2].toLowerCase();
    const key = `${analyte}:${value}`;
    if (reported.has(key)) continue;
    const analyteInSource = sourceHasAnalyte(source, sourceCompact, analyte);
    const valueInSource = sourceCompact.includes(value);
    if (analyteInSource && valueInSource) continue;
    reported.add(key);
    warnings.push(`검사 결과(${match[1]} ${match[2]})는 원문·표에서 확인된 값과 일치하지 않습니다.`);
  }

  return warnings;
}

/** 검토의견 내 회복/감소 서술과 회복 불명 서술 모순 및 근거 없는 Probable 단정을 검사한다. */
export function checkRecoveryContradiction(
  opinion: string,
  dechallengeImproved?: boolean | null,
): string[] {
  const text = opinion.trim();
  if (!text) return [];
  const violations: string[] = findRecoveryContradictions(text, dechallengeImproved);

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

/** 의심약 투약 시작일과 이상반응 발현일의 시간적 선후관계와 일수 차이를 결정론적으로 계산한다. */
export function buildDeterministicTemporalFacts(curCase: AdrCase): string[] {
  const facts: string[] = [];
  const seen = new Set<string>();
  const add = (fact: string) => {
    if (seen.has(fact)) return;
    seen.add(fact);
    facts.push(fact);
  };
  for (const suspect of curCase.suspectRows) {
    const drug = suspect.drug.trim();
    const drugStart = suspect.startDate.trim();
    if (!drug || !drugStart) continue;
    for (const adr of curCase.adrRows) {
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
