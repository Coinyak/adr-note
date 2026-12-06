import type { AdrCase } from '../types/adr';
import { comparePartialDates, isValidIsoDate } from './dateValidation';

export interface DosageInvariantResult {
  violations: string[];
  warnings: string[];
}

const COMPOUND_STRENGTH_RE =
  /\b\d+(?:\.\d+)?(?:\/\d+(?:\.\d+)?)+(?:\s*(?:mg|mcg|ug|µg|g|ml|iu|u|%))?\b/gi;
const SINGLE_DOSAGE_RE =
  /\b(\d+(?:\.\d+)?)\s*(mg|mcg|ug|µg|g|ml|iu)(?:\s*\/\s*(?:ml|l|mg|g))?\b/gi;

const ANCHORED_SYMPTOM_TERMS: readonly string[] = [
  '복통',
  '소화불량',
  '속쓰림',
  '두통',
  '두근거림',
  '심계항진',
  '발목부종',
  '부종',
  '저림',
  '몸살',
  '식은땀',
  '두드러기',
  '발진',
  '가려움',
  '소양감',
  '오심',
  '구역',
  '구토',
  '설사',
  '어지럼',
  '호흡곤란',
  '아나필락시스',
  '역설적 흥분',
  '근육통',
  '횡문근융해',
  '간수치 상승',
  'ck 상승',
];

function normalizeDosageToken(raw: string): string {
  return raw.replace(/\s+/g, '').toLowerCase();
}

function stripTrailingUnit(token: string): string {
  return token.replace(/(?:mg|mcg|ug|µg|g|ml|iu|u|%)$/i, '');
}

/** 텍스트에서 단일 용량과 슬래시 구분 복합제 함량 토큰을 정규화해 추출한다. */
export function extractDosageTokens(text: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];

  const withoutCompound = text.replace(COMPOUND_STRENGTH_RE, (match) => {
    const norm = normalizeDosageToken(match);
    if (norm && !seen.has(norm)) {
      seen.add(norm);
      out.push(norm);
    }
    return ' '.repeat(match.length);
  });
  for (const m of withoutCompound.matchAll(SINGLE_DOSAGE_RE)) {
    const norm = normalizeDosageToken(m[0]);
    if (norm && !seen.has(norm)) {
      seen.add(norm);
      out.push(norm);
    }
  }
  return out;
}

/** 원문 대비 복합제 함량 변조와 동일 약물 구간 내 용량 중복 표기를 검사한다. */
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
    const srcCompounds = Array.from(src.matchAll(COMPOUND_STRENGTH_RE)).map((m) =>
      stripTrailingUnit(normalizeDosageToken(m[0])),
    );
    const outCompounds = Array.from(out.matchAll(COMPOUND_STRENGTH_RE)).map((m) => ({
      raw: m[0].trim(),
      core: stripTrailingUnit(normalizeDosageToken(m[0])),
    }));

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
  }

  const singleHits = Array.from(out.matchAll(SINGLE_DOSAGE_RE)).map((m) => ({
    token: normalizeDosageToken(m[0]),
    index: m.index ?? 0,
    end: (m.index ?? 0) + m[0].length,
  }));

  const warnedDuplicates = new Set<string>();
  for (let i = 1; i < singleHits.length; i++) {
    const prev = singleHits[i - 1];
    const curr = singleHits[i];
    if (prev.token === curr.token && curr.index - prev.end <= 40) {
      const between = out.slice(prev.end, curr.index);
      if (!/[.!?\n]/.test(between) && !warnedDuplicates.has(curr.token)) {
        warnedDuplicates.add(curr.token);
        warnings.push(`동일 약물 표기 구간에 용량(${curr.token})이 중복 기재되었습니다.`);
      }
    }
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

  const hasImprovementPhrase =
    /(?:감소(?:하|되|됨)|호전되었|호전되어|호전됨|정상화|소실(?:되|하))/.test(text);
  const hasUnknownRecoveryPhrase =
    /(?:회복\s*여부(?:를|는)?\s*확인할\s*수\s*없|회복\s*(?:여부\s*)?불명|호전\s*(?:여부\s*)?미상|회복\s*여부\s*미상)/.test(
      text,
    );

  if ((hasImprovementPhrase || dechallengeImproved === true) && hasUnknownRecoveryPhrase) {
    violations.push(
      '호전 또는 수치 감소 서술과 회복 여부 미상/확인 불가 서술이 한 검토의견에서 모순됩니다.',
    );
  }

  if (
    dechallengeImproved === null &&
    /(?:\bprobable\b|상당히\s*확실함)/i.test(text) &&
    !/(?:probable\s*(?:으로|로)\s*보기\s*어렵|probable\s*해당\s*없)/i.test(text)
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
  const src = sourceText.trim();
  const out = outputText.trim();
  if (!src || !out) return [];

  const anchorPool = [src, ...allowedSymptoms].join(' ').replace(/\s+/g, ' ').toLowerCase();
  const normalizedOut = out.replace(/\s+/g, ' ').toLowerCase();
  const violations: string[] = [];

  for (const sym of ANCHORED_SYMPTOM_TERMS) {
    if (!normalizedOut.includes(sym)) continue;
    const isCkAnchored =
      sym === 'ck 상승' &&
      anchorPool.includes('ck') &&
      /(?:상승|증가|\d{3,})/.test(anchorPool);
    if (!anchorPool.includes(sym) && !isCkAnchored) {
      violations.push(`원문에 없는 증상('${sym}')이 출력에 추가되었습니다.`);
    }
  }

  return violations;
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
          facts.push(`- ${drug} → ${term}: 투약 시작 ${drugStart}, 발현 ${adrStart} (투약 후 발현, +${diff}일)`);
        } else if (diff === 0) {
          facts.push(`- ${drug} → ${term}: 투약 시작 ${drugStart}, 발현 ${adrStart} (투약 당일 발현, 0일)`);
        } else {
          facts.push(`- ${drug} → ${term}: 투약 시작 ${drugStart}, 발현 ${adrStart} (투약 전 발현 · 시간 역전 주의, ${diff}일)`);
        }
      } else if (cmp <= 0) {
        facts.push(`- ${drug} → ${term}: 투약 시작 ${drugStart}, 발현 ${adrStart} (투약 후 또는 동일 시기 발현)`);
      } else {
        facts.push(`- ${drug} → ${term}: 투약 시작 ${drugStart}, 발현 ${adrStart} (투약 전 발현 · 시간 역전 주의)`);
      }
    }
  }
  return facts;
}
