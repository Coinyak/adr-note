import type { ClinicalFactsPayload } from '../services/tauri/clinical';
import type { AdrCase } from '../types/adr';

/** Extracts canonical WHO-UMC key from English/Korean label strings. */
export function extractWhoKey(whoText: string): string | null {
  const s = (whoText || '').trim();
  if (!s || s === '미평가') return null;
  if (/unassessable/i.test(s) || /평가불가/.test(s)) return 'Unassessable';
  if (/conditional/i.test(s) || /평가곤란|조건부/.test(s)) return 'Conditional';
  if (/unlikely/i.test(s) || /가능성\s*적음/.test(s)) return 'Unlikely';
  if (/probable/i.test(s) || /상당히\s*확실함/.test(s)) return 'Probable';
  if (/possible/i.test(s) || /가능함/.test(s)) return 'Possible';
  if (/certain/i.test(s) || /확실함/.test(s)) return 'Certain';
  return null;
}

export function isInsufficientCausalityFacts(facts: ClinicalFactsPayload): boolean {
  // 시간적 선후관계가 없으면 WHO-UMC는 Unassessable이므로 한국형·Naranjo 수치 점수도 남기지 않는다.
  // 중단 후 호전만 확인된 경우에도 세 척도를 같은 정책(평가불가)으로 맞춘다.
  return facts.temporalOk === null;
}

export function formatCausalityScaleSummary(score: number, grade: string): string {
  const clean = (grade || '').trim();
  if (!clean || clean === 'Unassessable' || clean === '평가불가') {
    return '평가불가 (정보 부족)';
  }
  return `${score}점 (${clean})`;
}

/**
 * WHO-UMC 등급에 붙는 한국어 괄호 표기. 등급을 바꿀 때 괄호도 같은 뜻으로
 * 맞춰 "Unassessable (가능함)"처럼 서로 모순되는 표기가 남지 않게 한다.
 */
const WHO_KO_LABEL: Record<string, string> = {
  Certain: '확실함',
  Probable: '상당히 확실함',
  Possible: '가능함',
  Unlikely: '가능성 적음',
  Conditional: '조건부',
  Unassessable: '평가불가',
};

function whoGradeKey(value: string): string | null {
  const match = (value || '').match(/(Certain|Probable|Possible|Unlikely|Conditional|Unassessable)/i);
  return match ? match[1] : null;
}

function pairWhoGrades(evalSummary: AdrCase['evalSummary']): string[] {
  return (evalSummary.pairEvals || [])
    .map((pair) => whoGradeKey(pair.who))
    .filter((key): key is string => Boolean(key));
}

/**
 * 쌍별 한국형·Naranjo 표기를 동기화 판정 키로 바꾼다.
 * `평가불가` 쌍도 키에 포함해 `평가불가 + 4점` 혼재를 단일 점수로 오인하지 않는다.
 */
function pairScaleKey(value?: string): string | null {
  const text = (value || '').trim();
  if (!text) return null;
  if (text.includes('평가불가')) return '평가불가';
  const score = text.match(/(-?\d+)\s*점/)?.[1];
  return score ?? null;
}

function pairScaleKeys(evalSummary: AdrCase['evalSummary'], field: 'kor' | 'naranjo'): string[] {
  return (evalSummary.pairEvals || [])
    .map((pair) => pairScaleKey(pair[field]))
    .filter((key): key is string => Boolean(key));
}

/**
 * 다중 쌍 보고서에서 쌍별 등급이 서로 다르면 검토의견의 한 등급 표기가 어느
 * 쌍을 가리키는지 알 수 없다. 이때 사례 대표값으로 문장을 덮어쓰지 않는다.
 */
function canSyncDimension(
  targetKey: string,
  pairKeys: string[],
): { allowed: boolean; warning?: string } {
  if (pairKeys.length <= 1) return { allowed: true };
  const uniform = pairKeys.every((key) => key.toLowerCase() === targetKey.toLowerCase());
  if (uniform) return { allowed: true };
  return {
    allowed: false,
    warning: '쌍별 인과성 등급이 서로 달라 검토의견의 등급 표기를 자동 동기화하지 않았습니다.',
  };
}

/**
 * 표·쌍별 계산에서 확정된 최종 인과성 등급/점수와 AI가 작성한 검토의견 내
 * WHO-UMC·한국형·Naranjo 표기가 충돌하면 최종 평가표 값으로 동기화한다.
 */
export function reconcileOpinionCausality(
  opinion: string,
  evalSummary: AdrCase['evalSummary'],
): { opinion: string; warnings: string[] } {
  const original = (opinion || '').trim();
  if (!original || !evalSummary.who || evalSummary.who === '미평가') {
    return { opinion, warnings: [] };
  }
  const targetWho = shortWhoLabel(evalSummary.who);
  const warnings: string[] = [];
  let next = opinion;
  const pairWho = pairWhoGrades(evalSummary);

  if (targetWho) {
    const whoGuard = canSyncDimension(targetWho, pairWho);
    if (!whoGuard.allowed) {
      if (whoGuard.warning) warnings.push(whoGuard.warning);
    } else {
      const whoMentionRe = /\b(WHO[-\s]?UMC)\s*(?:기준상?|등급|판정|:|은|는)?\s*['"‘“]?(Certain|Probable|Possible|Unlikely|Conditional|Unassessable)(\s*\([^)'"’”]+\))?['"’”]?/gi;
      next = next.replace(whoMentionRe, (full, _prefix: string, foundGrade: string, paren?: string) => {
        if (foundGrade.toLowerCase() === targetWho.toLowerCase()) {
          if (!paren) return full;
          const targetKo = WHO_KO_LABEL[targetWho];
          if (!targetKo) return full;
          const synced = full.replace(paren, ` (${targetKo})`);
          if (synced !== full) {
            warnings.push(
              `검토의견의 WHO-UMC(${foundGrade}) 한국어 표기가 최종 평가표(${targetWho})와 달라 일치시켰습니다.`,
            );
          }
          return synced;
        }
        warnings.push(`검토의견의 WHO-UMC(${foundGrade})가 최종 평가표(${targetWho})와 달라 일치시켰습니다.`);
        const targetKo = WHO_KO_LABEL[targetWho];
        if (paren && targetKo) {
          return full
            .replace(new RegExp(foundGrade, 'i'), targetWho)
            .replace(paren, ` (${targetKo})`);
        }
        return full.replace(new RegExp(foundGrade, 'i'), targetWho);
      });
    }
  }

  const targetKor = (evalSummary.kor || '').trim();
  if (targetKor && targetKor !== '미평가') {
    const targetKorScore = targetKor.match(/(-?\d+)\s*점/)?.[1];
    const targetKorGrade = targetKor.match(/\(([^)]+)\)/)?.[1]?.trim();
    const pairKor = pairScaleKeys(evalSummary, 'kor');
    const korGuard = canSyncDimension(
      targetKor.includes('평가불가') ? '평가불가' : targetKorScore || targetKor,
      pairKor,
    );
    if (!korGuard.allowed) {
      if (korGuard.warning) warnings.push(korGuard.warning);
    } else {
      const korMentionRe = /(한국형(?:\s*v?2\.0)?)\s*(?:체크(?:리스트)?|기준|점수|:)?\s*(-?\d+)\s*점(?:\s*\(([^)]+)\))?/gi;
      next = next.replace(korMentionRe, (full, label: string, foundScore: string, foundGrade?: string) => {
        if (targetKor.includes('평가불가')) {
          warnings.push(`검토의견의 한국형 점수(${foundScore}점)가 최종 평가표(${targetKor})와 달라 일치시켰습니다.`);
          return `${label} ${targetKor}`;
        }
        const gradeMismatch = Boolean(
          foundGrade &&
            targetKorGrade &&
            foundGrade.trim().toLowerCase() !== targetKorGrade.toLowerCase(),
        );
        if ((targetKorScore !== undefined && foundScore !== targetKorScore) || gradeMismatch) {
          warnings.push(`검토의견의 한국형 표기(${foundScore}점${foundGrade ? ` ${foundGrade.trim()}` : ''})가 최종 평가표(${targetKor})와 달라 일치시켰습니다.`);
          return `${label} ${targetKor}`;
        }
        return full;
      });
    }
  }

  const targetNaranjo = (evalSummary.naranjo || '').trim();
  if (targetNaranjo && targetNaranjo !== '미평가') {
    const targetNaranjoScore = targetNaranjo.match(/(-?\d+)\s*점/)?.[1];
    const targetNaranjoGrade = targetNaranjo.match(/\(([^)]+)\)/)?.[1]?.trim();
    const pairNaranjo = pairScaleKeys(evalSummary, 'naranjo');
    const naranjoGuard = canSyncDimension(
      targetNaranjo.includes('평가불가') ? '평가불가' : targetNaranjoScore || targetNaranjo,
      pairNaranjo,
    );
    if (!naranjoGuard.allowed) {
      if (naranjoGuard.warning) warnings.push(naranjoGuard.warning);
    } else {
      const naranjoMentionRe = /(Naranjo|나란조)\s*(?:척도|알고리즘|점수|:)?\s*(-?\d+)\s*점(?:\s*\(([^)]+)\))?/gi;
      next = next.replace(naranjoMentionRe, (full, label: string, foundScore: string, foundGrade?: string) => {
        if (targetNaranjo.includes('평가불가')) {
          warnings.push(`검토의견의 Naranjo 점수(${foundScore}점)가 최종 평가표(${targetNaranjo})와 달라 일치시켰습니다.`);
          return `${label} ${targetNaranjo}`;
        }
        const gradeMismatch = Boolean(
          foundGrade &&
            targetNaranjoGrade &&
            foundGrade.trim().toLowerCase() !== targetNaranjoGrade.toLowerCase(),
        );
        if ((targetNaranjoScore !== undefined && foundScore !== targetNaranjoScore) || gradeMismatch) {
          warnings.push(`검토의견의 Naranjo 표기(${foundScore}점${foundGrade ? ` ${foundGrade.trim()}` : ''})가 최종 평가표(${targetNaranjo})와 달라 일치시켰습니다.`);
          return `${label} ${targetNaranjo}`;
        }
        return full;
      });
    }
  }

  return { opinion: next, warnings: Array.from(new Set(warnings)) };
}

/** "Possible (가능함)" → "Possible" 처럼 등급 표기를 짧게 줄인다. */
export function shortWhoLabel(whoText: string): string {
  const key = extractWhoKey(whoText);
  return key || (whoText || '미평가').trim();
}
