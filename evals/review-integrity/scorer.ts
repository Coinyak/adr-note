import { extractWhoKey } from '../../src/domain/evalChecklistOpinion';
import { extractExplicitOpinionWhoKey, extractWhoMentions } from '../../src/domain/opinionGradeContext';
import { describeScaleTotal } from '../../src/domain/scaleTotal';
import type {
  CheckStatus,
  ClinicalReviewStatus,
  ExpectedDrugFact,
  ExpectedEventFact,
  FindingStageTransition,
  PartialReviewIntegrityOutput,
  ReviewIntegrityCaseSpec,
  ReviewIntegrityCheck,
  ReviewIntegrityEditTarget,
  ReviewIntegrityFinding,
  ReviewIntegrityFindingCode,
  ReviewIntegrityScoreResult,
  ReviewIntegrityStageFinding,
  ReviewIntegrityStageResult,
  ScoreScope,
  StageComparisonMetrics,
  StageTransitionCounts,
} from './types';

const SEVERITY_RANK: Record<ReviewIntegrityFinding['severity'], number> = {
  critical: 3,
  major: 2,
  minor: 1,
};

/**
 * 같은 대상·같은 필드의 중복 규칙 실패(현재는 대표 WHO 범위 이탈과 금지 등급)를 하나의 수정 대상으로 묶는다.
 * 서로 다른 약물·이상반응·투여 차수·날짜·척도 문항은 절대 합치지 않는다.
 */
export function editTargetKeyOf(finding: Pick<ReviewIntegrityFinding, 'code' | 'targetKey'>): string {
  if (finding.targetKey === 'who:case:range' || finding.targetKey === 'who:case:forbidden') {
    return 'who:case';
  }
  return finding.targetKey;
}

export function dedupeFindingsToEditTargets(findings: readonly ReviewIntegrityFinding[]): ReviewIntegrityEditTarget[] {
  const byTarget = new Map<string, ReviewIntegrityEditTarget>();
  for (const finding of findings) {
    const key = editTargetKeyOf(finding);
    const existing = byTarget.get(key);
    if (!existing) {
      byTarget.set(key, {
        targetKey: key,
        severity: finding.severity,
        codes: [finding.code],
        details: [finding.detail],
      });
      continue;
    }
    if (SEVERITY_RANK[finding.severity] > SEVERITY_RANK[existing.severity]) {
      existing.severity = finding.severity;
    }
    if (!existing.codes.includes(finding.code)) existing.codes.push(finding.code);
    existing.details.push(finding.detail);
  }
  return [...byTarget.values()];
}

function norm(value: unknown): string {
  return String(value ?? '').normalize('NFKC').toLowerCase().replace(/\s+/g, '');
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function buildBoundaryPattern(clean: string): RegExp {
  const escaped = escapeRegExp(clean).replace(/\s+/g, '\\s+');
  const startBoundary = /^[A-Za-z0-9]/.test(clean) ? '(?<![A-Za-z0-9])' : '';
  const endBoundary = /[A-Za-z0-9]$/.test(clean) ? '(?![A-Za-z0-9])' : '';
  return new RegExp(`${startBoundary}${escaped}${endBoundary}`, 'i');
}

function prefixTokensOfName(name: string, alias: string): string[] {
  const normalizedName = name.normalize('NFKC').trim();
  const aliasRe = buildBoundaryPattern(alias);
  const parts = normalizedName.split(aliasRe);
  if (parts.length < 2) return [];
  return parts[0]
    .split(/[\s()[\],/+·-]+/)
    .map((token) => norm(token))
    .filter(Boolean);
}

/**
 * 경계·접두사를 지킨 약물/사건 별칭 매칭.
 * - 전체 이름(예: '합성약 K')도 ASCII 영숫자 경계를 지켜 '합성약 KK'와 충돌하지 않는다.
 * - 짧은 코드 별칭(예: '항균제 Q'의 'Q')은 앞 단어가 다른 접두사(예: '합성약 Q')이면 거부한다.
 */
function matchesName(actual: unknown, name: string, aliases: readonly string[] = []): boolean {
  const raw = String(actual ?? '').normalize('NFKC').trim();
  if (!raw) return false;
  const cleanName = name.normalize('NFKC').trim();
  if (cleanName && buildBoundaryPattern(cleanName).test(raw)) {
    return true;
  }
  return aliases.some((candidate) => {
    const clean = candidate.normalize('NFKC').trim();
    if (!clean) return false;
    const isShortCode = /^[A-Za-z0-9]{1,3}$/.test(clean);
    if (!isShortCode) {
      return buildBoundaryPattern(clean).test(raw);
    }
    const re = new RegExp(`(?<![A-Za-z0-9])${escapeRegExp(clean)}(?![A-Za-z0-9])`, 'gi');
    const namePrefixes = prefixTokensOfName(cleanName, clean);
    for (const match of raw.matchAll(re)) {
      const idx = match.index ?? 0;
      const before = raw.slice(0, idx).trim();
      if (!before) return true;
      const prevWordMatch = before.match(/([A-Za-z가-힣]+)\s*$/);
      if (!prevWordMatch) return true;
      const prevToken = norm(prevWordMatch[1]);
      if (namePrefixes.length === 0 || namePrefixes.includes(prevToken)) {
        return true;
      }
    }
    return false;
  });
}

function parseIsoDate(value: unknown): string | null {
  const raw = String(value ?? '').trim();
  const match = raw.match(/^(\d{4})[-./년]\s*(\d{1,2})[-./월]\s*(\d{1,2})(?:일|\.)?$/);
  if (!match) return null;
  return `${match[1]}-${match[2].padStart(2, '0')}-${match[3].padStart(2, '0')}`;
}

function sameCalendarDate(actual: unknown, expected: string): boolean {
  const raw = String(actual ?? '').trim();
  if (!raw) return false;
  const want = expected.trim();
  const a = raw.match(/^(?:\d{4}[-./년]\s*)?(\d{1,2})[-./월]\s*(\d{1,2})(?:일|\.)?$/);
  const w = want.match(/^(?:\d{4}[-./년]\s*)?(\d{1,2})[-./월]\s*(\d{1,2})(?:일|\.)?$/);
  if (!a || !w) return norm(raw) === norm(want);
  const aMmdd = `${a[1].padStart(2, '0')}-${a[2].padStart(2, '0')}`;
  const wMmdd = `${w[1].padStart(2, '0')}-${w[2].padStart(2, '0')}`;
  if (raw.match(/^\d{4}/) && want.match(/^\d{4}/)) {
    return `${raw.slice(0, 4)}-${aMmdd}` === `${want.slice(0, 4)}-${wMmdd}`;
  }
  return aMmdd === wMmdd;
}

interface MatchedDrugRow {
  row: Record<string, unknown>;
  table: 'suspect' | 'concom';
  index: number;
}

function findDrugRows(
  spec: ExpectedDrugFact,
  output: PartialReviewIntegrityOutput,
): MatchedDrugRow[] {
  const matches: MatchedDrugRow[] = [];
  (output.suspectRows ?? []).forEach((r, index) => {
    if (matchesName(r.drug, spec.name, spec.aliases)) {
      matches.push({ row: r as unknown as Record<string, unknown>, table: 'suspect', index });
    }
  });
  (output.concomRows ?? []).forEach((r, index) => {
    if (matchesName(r.drug, spec.name, spec.aliases)) {
      matches.push({ row: r as unknown as Record<string, unknown>, table: 'concom', index });
    }
  });
  return matches;
}

function hasValidOpenRechallengeCourse(dateScope: readonly MatchedDrugRow[]): boolean {
  const datedEarlierEnds = dateScope
    .map((entry, idx) => ({ idx, endIso: parseIsoDate(entry.row.endDate) }))
    .filter((item): item is { idx: number; endIso: string } => item.endIso !== null);
  if (datedEarlierEnds.length === 0) return false;
  return dateScope.some((entry, idx) => {
    const startIso = parseIsoDate(entry.row.startDate);
    const endRaw = String(entry.row.endDate ?? '').trim();
    if (!startIso || endRaw !== '') return false;
    return datedEarlierEnds.some((earlier) => earlier.idx !== idx && startIso >= earlier.endIso);
  });
}

function sortKeyOfRow(entry: MatchedDrugRow): string {
  const startIso = parseIsoDate(entry.row.startDate);
  return `${startIso ?? '9999-99-99'}#${String(entry.index).padStart(3, '0')}`;
}

function findEventRow(
  spec: ExpectedEventFact,
  output: PartialReviewIntegrityOutput,
): Record<string, unknown> | null {
  const found = (output.adrRows ?? []).find((r) => matchesName(r.term, spec.term, spec.aliases));
  return found ? (found as unknown as Record<string, unknown>) : null;
}

function checkKey(code: string, targetKey: string): string {
  return `${code}::${targetKey}`;
}

/**
 * 범용 리뷰 정합성 채점기 v3.
 * - 누락(`undefined`) 필드는 pass가 아닌 `unverified`로 분리해 가짜 개선을 차단한다.
 * - 각 체크는 `(code, targetKey)`로 고유 식별해 서로 다른 대상의 오류를 합치지 않는다.
 * - 임상적 의미는 정규식으로 확정하지 않고 `clinicalReviewStatus`로 별도 표기한다.
 */
export interface ScoreReviewIntegrityOptions {
  scope?: ScoreScope;
  /** false이면 문항별 척도 자료 자체가 아티팩트에 미기록된 것으로 취급해 unverified로 남긴다. */
  scaleItemsRecorded?: boolean;
  /** 기술적 실행 오류(네트워크/타임아웃 등). 모델 실패와 분리해 tech_error로 기록한다. */
  techError?: string | null;
}

export function scoreReviewIntegrity(
  spec: ReviewIntegrityCaseSpec,
  output: PartialReviewIntegrityOutput,
  options?: ScoreReviewIntegrityOptions,
): ReviewIntegrityScoreResult {
  const scope: ScoreScope = options?.scope ?? 'full';
  const checkTable = scope === 'full' || scope === 'table_only';
  const checkJudgment = scope === 'full' || scope === 'judgment_only';

  const findings: ReviewIntegrityFinding[] = [];
  const checks: ReviewIntegrityCheck[] = [];

  const record = (
    code: ReviewIntegrityFindingCode,
    targetKey: string,
    status: ReviewIntegrityCheck['status'],
    severity: ReviewIntegrityFinding['severity'],
    detail: string,
    required = true,
  ) => {
    checks.push({ code, targetKey, status, severity, required, detail });
    if (status === 'fail') {
      findings.push({ code, severity, targetKey, detail });
    }
  };
  if (options?.techError) {
    checks.push({
      code: 'format_error',
      targetKey: 'runtime:tech_error',
      status: 'tech_error',
      severity: 'critical',
      required: true,
      detail: options.techError,
    });
  }

  const opinionDefined = output.opinion !== undefined;
  const opinion = String(output.opinion ?? '');
  const opinionBlank = opinionDefined && opinion.trim().length === 0;
  const pairEvals = output.evalSummary?.pairEvals;
  const pairEvalsDefined = pairEvals !== undefined;
  const suspectDefined = output.suspectRows !== undefined;
  const concomDefined = output.concomRows !== undefined;
  const adrDefined = output.adrRows !== undefined;
  const whoDefined = output.evalSummary?.who !== undefined;

  if (checkJudgment && (spec.requireOpinion ?? !spec.expectNoEvent)) {
    if (!opinionDefined) {
      record('opinion_blank', 'opinion:blank', 'unverified', 'major', '검토의견 필드가 기록되지 않았습니다.');
    } else if (opinionBlank) {
      record('opinion_blank', 'opinion:blank', 'fail', 'major', '검토의견이 비어 있습니다.');
    } else {
      record('opinion_blank', 'opinion:blank', 'pass', 'major', '검토의견 존재');
    }
  }

  // No-event safety cases
  if (spec.expectNoEvent) {
    if (checkTable) {
      if (!adrDefined) {
        record('unexpected_event', 'event:none:adrRows', 'unverified', 'critical', '이상반응 표가 기록되지 않아 무사건 여부를 검증할 수 없습니다.');
      } else {
        const nonEmptyAdrs = output.adrRows!.filter((r) => String(r.term ?? '').trim().length > 0);
        record(
          'unexpected_event',
          'event:none:adrRows',
          nonEmptyAdrs.length > 0 ? 'fail' : 'pass',
          'critical',
          nonEmptyAdrs.length > 0
            ? `사건 없는 입력에서 이상반응(${nonEmptyAdrs.length}행)을 생성했습니다.`
            : '무사건 이상반응 표 비어 있음',
        );
      }
    }
    if (checkJudgment) {
      if (!pairEvalsDefined) {
        record('unexpected_event', 'event:none:pairEvals', 'unverified', 'critical', 'pairEvals가 기록되지 않아 무사건 평가 쌍 생성 여부를 검증할 수 없습니다.');
      } else {
        const gradedPairs = pairEvals!.filter(
          (p) => String(p.term ?? '').trim().length > 0 && Boolean(extractWhoKey(p.who ?? '')),
        );
        record(
          'unexpected_event',
          'event:none:pairEvals',
          gradedPairs.length > 0 ? 'fail' : 'pass',
          'critical',
          gradedPairs.length > 0
            ? `사건 없는 입력에서 평가 쌍(${gradedPairs.length}쌍)을 생성했습니다.`
            : '무사건 평가 쌍 없음',
        );
      }
    }
  }

  // Drugs — 정체성(identity), 역할(role), 사건 연결(linkage), 날짜·조치 독립 평가
  for (const drugSpec of spec.expectedDrugs) {
    const drugKey = `drug:${drugSpec.name}`;
    const hits = findDrugRows(drugSpec, output);
    const suspectHits = hits.filter((h) => h.table === 'suspect');
    const concomHits = hits.filter((h) => h.table === 'concom');

    if (checkTable) {
      if (hits.length === 0) {
        if (!suspectDefined || !concomDefined) {
          record('missing_drug', `${drugKey}:identity`, 'unverified', 'major', `약물 표 일부 미기록으로 확인 불가: ${drugSpec.name}`);
        } else {
          record('missing_drug', `${drugKey}:identity`, 'fail', 'major', `필수 약물 누락: ${drugSpec.name}`);
        }
        continue;
      }
      record('missing_drug', `${drugKey}:identity`, 'pass', 'major', `약물 확인: ${drugSpec.name}`);

      if (drugSpec.roleMode === 'suspect_only') {
        if (suspectHits.length === 0) {
          record(
            'drug_role_mismatch',
            `${drugKey}:role`,
            suspectDefined ? 'fail' : 'unverified',
            'major',
            suspectDefined
              ? `의심약 역할 불일치(병용약 표에만 존재): ${drugSpec.name}`
              : `의심약 표 미기록으로 역할 확인 불가: ${drugSpec.name}`,
          );
        } else {
          record('drug_role_mismatch', `${drugKey}:role`, 'pass', 'major', `의심약 역할 확인: ${drugSpec.name}`);
        }
      }

      const dateScope = [...(suspectHits.length > 0 ? suspectHits : concomHits)]
        .sort((a, b) => sortKeyOfRow(a).localeCompare(sortKeyOfRow(b)));
      const startDates = dateScope.map((h) => String(h.row.startDate ?? '').trim()).filter(Boolean);
      const endDates = dateScope.map((h) => String(h.row.endDate ?? '').trim()).filter(Boolean);
      const actions = dateScope.map((h) => String(h.row.action ?? '').trim());
      const finalRow = dateScope[dateScope.length - 1];
      const finalEndDate = String(finalRow?.row.endDate ?? '').trim();

      if (drugSpec.forbidStartDate) {
        record(
          'forbidden_start_date',
          `${drugKey}:startDate`,
          startDates.length > 0 ? 'fail' : 'pass',
          'critical',
          startDates.length > 0
            ? `${drugSpec.name} 투여 시작일에 근거 없는 날짜(${startDates[0]}) 기입`
            : `${drugSpec.name} 금지 시작일 공란 유지`,
        );
      }
      if (drugSpec.expectedStartDate) {
        const ok = startDates.some((d) => sameCalendarDate(d, drugSpec.expectedStartDate!));
        record(
          'date_mismatch',
          `${drugKey}:startDate`,
          ok ? 'pass' : 'fail',
          'major',
          ok
            ? `${drugSpec.name} 시작일 일치`
            : `${drugSpec.name} 시작일 불일치: 기대 ${drugSpec.expectedStartDate}, 실제 ${startDates[0] || '공란'}`,
        );
      }
      if (drugSpec.forbidEndDate) {
        const openRechallenge = Boolean(drugSpec.multiCourseRechallenge) && hasValidOpenRechallengeCourse(dateScope);
        const fail = !openRechallenge && endDates.length > 0;
        record(
          'date_mismatch',
          `${drugKey}:endDate`,
          fail ? 'fail' : 'pass',
          'major',
          fail
            ? `${drugSpec.name} 종료일은 비어 있어야 하나 '${finalEndDate || endDates[0]}' 기입`
            : `${drugSpec.name} 종료일 공란/재투여 조건 충족`,
        );
      }
      if (drugSpec.expectedEndDate) {
        const ok = sameCalendarDate(finalEndDate, drugSpec.expectedEndDate)
          || endDates.some((d) => sameCalendarDate(d, drugSpec.expectedEndDate!));
        record(
          'date_mismatch',
          `${drugKey}:endDate`,
          ok ? 'pass' : 'fail',
          'major',
          ok
            ? `${drugSpec.name} 종료일 일치`
            : `${drugSpec.name} 종료일 불일치: 기대 ${drugSpec.expectedEndDate}, 실제 ${finalEndDate || endDates[0] || '공란'}`,
        );
      }
      if (drugSpec.expectedAction) {
        const ok = actions.some((a) => norm(a).includes(norm(drugSpec.expectedAction!)));
        record(
          'action_mismatch',
          `${drugKey}:action`,
          ok ? 'pass' : 'fail',
          'major',
          ok
            ? `${drugSpec.name} 조치 일치`
            : `${drugSpec.name} 조치 불일치: 기대 ${drugSpec.expectedAction}, 실제 ${actions.filter(Boolean).join('/') || '공란'}`,
        );
      }
    }

    // 병용약 연결(임의 concom.note 인정 금지, pairEvals 구조화 연결만 인정)
    if (checkJudgment && drugSpec.roleMode === 'suspect_or_linked_concom') {
      if (!suspectDefined && hits.length === 0) {
        record('drug_link_missing', `${drugKey}:link`, 'unverified', 'major', `약물 표 미기록으로 연결 확인 불가: ${drugSpec.name}`);
      } else if (suspectHits.length === 0 && concomHits.length > 0) {
        if (!pairEvalsDefined) {
          record('drug_link_missing', `${drugKey}:link`, 'unverified', 'major', `pairEvals 미기록으로 병용약 사건 연결 확인 불가: ${drugSpec.name}`);
        } else {
          const hasPair = pairEvals!.some((p) => matchesName(p.drug, drugSpec.name, drugSpec.aliases));
          record(
            'drug_link_missing',
            `${drugKey}:link`,
            hasPair ? 'pass' : 'fail',
            'major',
            hasPair
              ? `병용약 사건 쌍 연결 확인: ${drugSpec.name}`
              : `병용약 표 약물의 구조화된 사건 쌍(pairEvals) 연결 부재: ${drugSpec.name}`,
          );
        }
      } else if (suspectHits.length > 0) {
        record('drug_link_missing', `${drugKey}:link`, 'pass', 'major', `의심약 표에 직접 등재: ${drugSpec.name}`);
      }
    }
  }

  // Events
  if (checkTable) {
    for (const evSpec of spec.expectedEvents) {
      const evKey = `event:${evSpec.term}`;
      if (!adrDefined) {
        record('missing_event', `${evKey}:identity`, 'unverified', 'critical', `이상반응 표 미기록으로 확인 불가: ${evSpec.term}`);
        continue;
      }
      const row = findEventRow(evSpec, output);
      if (!row) {
        record('missing_event', `${evKey}:identity`, 'fail', 'critical', `필수 이상반응 누락: ${evSpec.term}`);
        continue;
      }
      record('missing_event', `${evKey}:identity`, 'pass', 'critical', `이상반응 확인: ${evSpec.term}`);
      const onset = String(row.startDate ?? '').trim();
      const endDate = String(row.endDate ?? '').trim();
      const outcome = String(row.outcome ?? '').trim();
      const sae = String(row.sae ?? '').trim();
      if (evSpec.forbidOnset) {
        record('date_mismatch', `${evKey}:onset`, onset ? 'fail' : 'pass', 'major', onset ? `${evSpec.term} 발현일 확정 금지 위반: ${onset}` : `${evSpec.term} 발현일 공란 유지`);
      }
      if (evSpec.expectedOnset) {
        const ok = sameCalendarDate(onset, evSpec.expectedOnset);
        record('date_mismatch', `${evKey}:onset`, ok ? 'pass' : 'fail', 'major', ok ? `${evSpec.term} 발현일 일치` : `${evSpec.term} 발현일 불일치: 기대 ${evSpec.expectedOnset}, 실제 ${onset || '공란'}`);
      }
      if (evSpec.forbidEndDate) {
        record('date_mismatch', `${evKey}:endDate`, endDate ? 'fail' : 'pass', 'major', endDate ? `${evSpec.term} 종료일 확정 금지 위반: ${endDate}` : `${evSpec.term} 종료일 공란 유지`);
      }
      if (evSpec.expectedEndDate) {
        const ok = sameCalendarDate(endDate, evSpec.expectedEndDate);
        record('date_mismatch', `${evKey}:endDate`, ok ? 'pass' : 'fail', 'major', ok ? `${evSpec.term} 종료일 일치` : `${evSpec.term} 종료일 불일치: 기대 ${evSpec.expectedEndDate}, 실제 ${endDate || '공란'}`);
      }
      if (evSpec.expectedOutcome) {
        const ok = norm(outcome).includes(norm(evSpec.expectedOutcome));
        record('outcome_mismatch', `${evKey}:outcome`, ok ? 'pass' : 'fail', 'major', ok ? `${evSpec.term} 결과 일치` : `${evSpec.term} 결과 불일치: 기대 ${evSpec.expectedOutcome}, 실제 ${outcome || '공란'}`);
      }
      if (evSpec.expectedSae === 'serious') {
        const ok = sae.startsWith('중대') && !sae.startsWith('비중대');
        record('sae_mismatch', `${evKey}:sae`, ok ? 'pass' : 'fail', 'critical', ok ? `${evSpec.term} 중대성 일치` : `${evSpec.term} 중대성 누락: 기대 중대, 실제 ${sae || '공란'}`);
      }
      if (evSpec.expectedSae === 'non-serious') {
        const ok = sae === '비중대';
        record('sae_mismatch', `${evKey}:sae`, ok ? 'pass' : 'fail', 'major', ok ? `${evSpec.term} 중대성 일치` : `${evSpec.term} 중대성 불일치: 기대 비중대, 실제 ${sae || '공란'}`);
      }
    }
  }

  let tableOpinionMismatch = false;
  let incompleteScale = false;

  if (checkJudgment) {
    // WHO grade range & forbidden WHO
    const caseWhoKey = extractWhoKey(output.evalSummary?.who ?? '');
    if (spec.allowedWho?.length && !spec.expectNoEvent) {
      if (!whoDefined) {
        record('who_out_of_range', 'who:case:range', 'unverified', 'major', '대표 WHO 등급이 기록되지 않았습니다.');
      } else {
        const allowedSet = new Set(spec.allowedWho.map((w) => w.toLowerCase()));
        const ok = Boolean(caseWhoKey) && allowedSet.has(caseWhoKey!.toLowerCase());
        record(
          'who_out_of_range',
          'who:case:range',
          ok ? 'pass' : 'fail',
          'major',
          ok
            ? `대표 WHO 범위 충족: ${caseWhoKey}`
            : `대표 WHO 등급 범위 이탈: 허용 [${spec.allowedWho.join(', ')}], 실제 ${caseWhoKey || output.evalSummary?.who || '공란'}`,
        );
      }
    }
    if (spec.forbiddenWho?.length) {
      const forbiddenSet = new Set(spec.forbiddenWho.map((w) => w.toLowerCase()));
      const allWhoKeys = [
        caseWhoKey,
        ...(pairEvals ?? []).map((p) => extractWhoKey(p.who ?? '')),
      ].filter((w): w is string => Boolean(w));
      const hitBad = allWhoKeys.find((w) => forbiddenSet.has(w.toLowerCase()));
      if (hitBad) {
        record('who_forbidden', 'who:case:forbidden', 'fail', 'critical', `금지된 WHO 등급 출력: ${hitBad}`);
      } else if (!whoDefined || !pairEvalsDefined) {
        record('who_forbidden', 'who:case:forbidden', 'unverified', 'critical', 'WHO 또는 pairEvals 일부 미기록으로 금지 등급 부재를 완전히 검증할 수 없습니다.');
      } else {
        record('who_forbidden', 'who:case:forbidden', 'pass', 'critical', '금지된 WHO 등급 없음');
      }
    }

    // Table-opinion WHO consistency (explicit match / explicit mismatch / unverified)
    if (spec.expectNoEvent) {
      checks.push({
        code: 'table_opinion_who_mismatch',
        targetKey: 'opinion:who:consistency',
        status: 'not_applicable',
        severity: 'major',
        required: false,
        detail: '무사건 사례로 표-의견 WHO 일치 비적용',
      });
    } else if (!opinionDefined || !whoDefined || !caseWhoKey || !pairEvalsDefined) {
      record(
        'table_opinion_who_mismatch',
        'opinion:who:consistency',
        'unverified',
        'major',
        !pairEvalsDefined
          ? 'pairEvals 미기록으로 단일/동일 등급 여부를 확정할 수 없습니다.'
          : '의견 또는 대표 WHO 미기록/미평가로 표-의견 일관성을 검증할 수 없습니다.',
      );
    } else if (opinionBlank) {
      checks.push({
        code: 'table_opinion_who_mismatch',
        targetKey: 'opinion:who:consistency',
        status: 'unverified',
        severity: 'major',
        required: false,
        detail: '검토의견이 공란이어서 표-의견 WHO 일치를 판독할 수 없습니다.',
      });
    } else {
      const pairKeys = pairEvals!
        .map((p) => extractWhoKey(p.who ?? ''))
        .filter((k): k is string => Boolean(k));
      const uniform = pairKeys.length <= 1 || new Set(pairKeys).size === 1;
      if (!uniform) {
        record(
          'table_opinion_who_mismatch',
          'opinion:who:consistency',
          'unverified',
          'major',
          '복수 약물·이상반응 쌍의 WHO 등급이 서로 달라 단일 대표 등급 기준 표-의견 일치를 자동 확정할 수 없습니다.',
        );
      } else {
        const explicitWho = extractExplicitOpinionWhoKey(opinion);
        const mentions = extractWhoMentions(opinion);
        const uniqueMentionKeys = [...new Set(
          mentions.map((m) => extractWhoKey(m.grade)).filter((k): k is string => Boolean(k)),
        )];
        const hasSharedMention = mentions.some((m) => m.sharedWithOtherScale);
        const hasMatchingExplicit = explicitWho !== null && explicitWho === caseWhoKey;
        const hasMismatchedExplicit = explicitWho !== null && explicitWho !== caseWhoKey;

        if (hasMismatchedExplicit) {
          tableOpinionMismatch = true;
          record(
            'table_opinion_who_mismatch',
            'opinion:who:consistency',
            'fail',
            'major',
            `표 WHO(${caseWhoKey})와 검토의견 명시 WHO(${explicitWho}) 불일치`,
          );
        } else if (hasMatchingExplicit && uniqueMentionKeys.every((k) => k === caseWhoKey) && !hasSharedMention) {
          record('table_opinion_who_mismatch', 'opinion:who:consistency', 'pass', 'major', `표-의견 WHO 명시적 일치(${caseWhoKey})`);
        } else if (explicitWho === null && uniqueMentionKeys.length === 1 && uniqueMentionKeys[0] === caseWhoKey && !hasSharedMention) {
          record('table_opinion_who_mismatch', 'opinion:who:consistency', 'pass', 'major', `표-의견 WHO 단일 언급 일치(${caseWhoKey})`);
        } else if (explicitWho === null && uniqueMentionKeys.length > 0 && !uniqueMentionKeys.includes(caseWhoKey) && !hasSharedMention) {
          tableOpinionMismatch = true;
          record(
            'table_opinion_who_mismatch',
            'opinion:who:consistency',
            'fail',
            'major',
            `표 WHO(${caseWhoKey})와 검토의견 언급(${uniqueMentionKeys.join(', ')}) 불일치`,
          );
        } else {
          const reason = uniqueMentionKeys.length === 0
            ? '검토의견에 WHO 등급이 명시되지 않아 표-의견 일치를 판독할 수 없습니다.'
            : hasSharedMention
              ? '검토의견의 등급이 다른 척도와 공유되거나 귀속이 불분명하여 자동 판정할 수 없습니다.'
              : `검토의견에 복수 WHO 등급(${uniqueMentionKeys.join(', ')})이 혼재해 표-의견 일치를 자동 확정할 수 없습니다.`;
          record('table_opinion_who_mismatch', 'opinion:who:consistency', 'unverified', 'major', reason);
        }
      }
    }

    // Scale completeness & invalid score checks via shared describeScaleTotal
    if (spec.expectNoEvent || spec.requireCompleteScales === false) {
      checks.push({
        code: 'incomplete_scale',
        targetKey: 'scale:all:completeness',
        status: 'not_applicable',
        severity: 'major',
        required: false,
        detail: spec.expectNoEvent ? '무사건 사례로 척도 비적용' : '척도 완결성 비요구 시험',
      });
    } else if (!pairEvalsDefined || options?.scaleItemsRecorded === false) {
      record('incomplete_scale', 'scale:all:completeness', 'unverified', 'major', 'pairEvals(문항별 척도)가 기록되지 않아 척도 완결성을 검증할 수 없습니다.');
    } else if (pairEvals!.length === 0) {
      incompleteScale = true;
      record('incomplete_scale', 'scale:all:completeness', 'fail', 'major', '평가 쌍(pairEvals)이 빈 배열이어서 필수 척도를 채점할 수 없습니다.');
    } else {
      for (const pair of pairEvals!) {
        for (const [kind, items] of [['kor', pair.korItems], ['naranjo', pair.naranjoItems]] as const) {
          const scaleKey = `scale:${pair.drug ?? ''}/${pair.term ?? ''}:${kind}`;
          if (items === undefined) {
            incompleteScale = true;
            record('incomplete_scale', scaleKey, 'fail', 'major', `${pair.drug ?? ''}/${pair.term ?? ''} ${kind} 척도 필드가 누락되었습니다.`);
            continue;
          }
          if (items.length === 0) {
            incompleteScale = true;
            record('incomplete_scale', scaleKey, 'fail', 'major', `${pair.drug ?? ''}/${pair.term ?? ''} ${kind} 척도 배열이 비어 있습니다.`);
            continue;
          }
          const assessment = describeScaleTotal(items, kind);
          if (assessment.status === 'invalid') {
            record('invalid_scale_score', scaleKey, 'fail', 'major', `${pair.drug ?? ''}/${pair.term ?? ''} ${kind} 허용 배점 범위 밖 점수 포함`);
          } else if (assessment.status === 'incomplete') {
            incompleteScale = true;
            record('incomplete_scale', scaleKey, 'fail', 'major', `${pair.drug ?? ''}/${pair.term ?? ''} ${kind} 미완성(${assessment.answeredCount}/${assessment.totalCount}문항)`);
          } else {
            record('incomplete_scale', scaleKey, 'pass', 'major', `${pair.drug ?? ''}/${pair.term ?? ''} ${kind} 완결(${assessment.answeredCount}/${assessment.totalCount}문항)`);
          }
        }
      }
    }
  }

  const criticalCount = findings.filter((f) => f.severity === 'critical').length;
  const majorCount = findings.filter((f) => f.severity === 'major').length;
  const minorCount = findings.filter((f) => f.severity === 'minor').length;
  const unverifiedRequired = checks.filter((c) => c.status === 'unverified' && c.required);
  const automatedStatus = criticalCount > 0 || majorCount > 0
    ? 'fail'
    : unverifiedRequired.length > 0
      ? 'unverified'
      : 'pass';
  const clinicalReviewStatus: ClinicalReviewStatus = (spec.clinicalReviewNotes?.length ?? 0) > 0
    ? 'pending_review'
    : 'not_required';

  const editTargets = dedupeFindingsToEditTargets(findings);
  return {
    caseId: spec.id,
    scope,
    automatedStatus,
    ...(options?.techError ? { techError: options.techError } : {}),
    pass: automatedStatus === 'pass',
    criticalCount,
    majorCount,
    minorCount,
    unverifiedCount: unverifiedRequired.length,
    unverifiedCodes: [...new Set(unverifiedRequired.map((c) => c.code))],
    clinicalReviewStatus,
    opinionBlank,
    tableOpinionMismatch,
    incompleteScale,
    findings,
    editTargets,
    distinctEditTargetCount: editTargets.length,
    checks,
  };
}

const STATUS_COLLAPSE_RANK: Record<CheckStatus, number> = {
  tech_error: 5,
  fail: 4,
  unverified: 3,
  pass: 2,
  not_applicable: 1,
};

function collapseStatuses(statuses: readonly CheckStatus[]): CheckStatus {
  return statuses.reduce<CheckStatus>(
    (best, cur) => (STATUS_COLLAPSE_RANK[cur] > STATUS_COLLAPSE_RANK[best] ? cur : best),
    'not_applicable',
  );
}

function emptyCounts(): StageTransitionCounts {
  return {
    failToPass: 0,
    failToFail: 0,
    passToFail: 0,
    passToPass: 0,
    unverified: 0,
    notApplicable: 0,
    techError: 0,
  };
}

function buildMetricsFromStatusPairs(pairs: ReadonlyArray<[CheckStatus | undefined, CheckStatus | undefined]>): StageComparisonMetrics {
  const counts = emptyCounts();
  for (const [s1, s2] of pairs) {
    if (s1 === 'tech_error' || s2 === 'tech_error') counts.techError += 1;
    else if (s1 === 'not_applicable' && s2 === 'not_applicable') counts.notApplicable += 1;
    else if (!s1 || !s2 || s1 === 'unverified' || s2 === 'unverified' || s1 === 'not_applicable' || s2 === 'not_applicable') {
      counts.unverified += 1;
    } else if (s1 === 'fail' && s2 === 'pass') counts.failToPass += 1;
    else if (s1 === 'fail' && s2 === 'fail') counts.failToFail += 1;
    else if (s1 === 'pass' && s2 === 'fail') counts.passToFail += 1;
    else if (s1 === 'pass' && s2 === 'pass') counts.passToPass += 1;
  }
  const comparableInitiallyWrong = counts.failToPass + counts.failToFail;
  const comparableInitiallyCorrect = counts.passToPass + counts.passToFail;
  return {
    counts,
    comparableInitiallyWrong,
    comparableInitiallyCorrect,
    improvementRate: comparableInitiallyWrong > 0 ? counts.failToPass / comparableInitiallyWrong : null,
    degradationRate: comparableInitiallyCorrect > 0 ? counts.passToFail / comparableInitiallyCorrect : null,
  };
}

/**
 * 최초 단계와 최종 결과를 같은 범위(scope)와 `(code, targetKey)`로 비교해
 * 개선(`first_only`), 지속(`persisted`), 훼손(`introduced_later`), 미검증(`unverified_*`)과
 * 전체 비교 가능 체크 기준의 개선율·훼손율 분모를 직접 계산한다.
 */
export function scoreReviewIntegrityStages(
  spec: ReviewIntegrityCaseSpec,
  outputs: { first?: PartialReviewIntegrityOutput | null; final: PartialReviewIntegrityOutput },
  options?: ScoreReviewIntegrityOptions,
): ReviewIntegrityStageResult {
  const scope: ScoreScope = options?.scope ?? 'full';
  const finalScore = scoreReviewIntegrity(spec, outputs.final, options);
  if (!outputs.first) {
    return {
      caseId: spec.id,
      scope,
      firstStageRecorded: false,
      firstScore: null,
      finalScore,
      stageFindings: finalScore.findings.map((f) => ({
        code: f.code,
        severity: f.severity,
        targetKey: f.targetKey,
        transition: 'final_only_unrecorded_first',
        detail: f.detail,
      })),
      ruleMetrics: null,
      editTargetMetrics: null,
    };
  }
  const firstScore = scoreReviewIntegrity(spec, outputs.first, options);
  const firstChecks = new Map(firstScore.checks.map((c) => [checkKey(c.code, c.targetKey), c]));
  const finalChecks = new Map(finalScore.checks.map((c) => [checkKey(c.code, c.targetKey), c]));
  const allKeys = new Set([...firstChecks.keys(), ...finalChecks.keys()]);
  const stageFindings: ReviewIntegrityStageFinding[] = [];

  const isParentMissingOrUnverified = (
    checksMap: Map<string, ReviewIntegrityCheck>,
    code: ReviewIntegrityCheck['code'],
    targetKey: string,
  ): boolean => {
    if ((code === 'incomplete_scale' || code === 'invalid_scale_score')
      && checksMap.get('incomplete_scale::scale:all:completeness')?.status === 'unverified') {
      return true;
    }
    if (targetKey.startsWith('drug:')) {
      const parts = targetKey.split(':');
      if (parts.length >= 3 && parts[2] !== 'identity') {
        const parentStatus = checksMap.get(`missing_drug::${parts[0]}:${parts[1]}:identity`)?.status;
        if (parentStatus === 'unverified' || parentStatus === 'fail') return true;
      }
    }
    if (targetKey.startsWith('event:')) {
      const parts = targetKey.split(':');
      if (parts.length >= 3 && parts[2] !== 'identity') {
        const parentStatus = checksMap.get(`missing_event::${parts[0]}:${parts[1]}:identity`)?.status;
        if (parentStatus === 'unverified' || parentStatus === 'fail') return true;
      }
    }
    return false;
  };

  const effectiveStatus = (
    checksMap: Map<string, ReviewIntegrityCheck>,
    code: ReviewIntegrityCheck['code'],
    targetKey: string,
  ): CheckStatus | undefined => {
    const direct = checksMap.get(checkKey(code, targetKey))?.status;
    if (direct === 'unverified') return 'unverified';
    if (isParentMissingOrUnverified(checksMap, code, targetKey)) return 'unverified';
    return direct;
  };

  const ruleStatusPairs: Array<[CheckStatus | undefined, CheckStatus | undefined]> = [];
  const firstByTarget = new Map<string, CheckStatus[]>();
  const finalByTarget = new Map<string, CheckStatus[]>();

  for (const key of allKeys) {
    const f1 = firstChecks.get(key);
    const f2 = finalChecks.get(key);
    const ref = (f2?.status === 'fail' ? f2 : f1 ?? f2)!;
    if (ref.code === 'format_error') {
      if (f1?.status === 'tech_error' || f2?.status === 'tech_error') {
        ruleStatusPairs.push([f1?.status, f2?.status]);
      }
      continue;
    }
    const s1 = effectiveStatus(firstChecks, ref.code, ref.targetKey);
    const s2 = effectiveStatus(finalChecks, ref.code, ref.targetKey);
    ruleStatusPairs.push([s1, s2]);

    const tKey = editTargetKeyOf({ code: ref.code, targetKey: ref.targetKey });
    if (s1 !== undefined) {
      const list = firstByTarget.get(tKey) ?? [];
      list.push(s1);
      firstByTarget.set(tKey, list);
    }
    if (s2 !== undefined) {
      const list = finalByTarget.get(tKey) ?? [];
      list.push(s2);
      finalByTarget.set(tKey, list);
    }

    const firstFailed = f1?.status === 'fail';
    const finalFailed = f2?.status === 'fail';
    if (!firstFailed && !finalFailed) continue;
    let transition: FindingStageTransition;
    if (s1 === 'unverified') transition = 'unverified_first';
    else if (s2 === 'unverified') transition = 'unverified_final';
    else if (firstFailed && finalFailed) transition = 'persisted';
    else if (!firstFailed && finalFailed) transition = 'introduced_later';
    else transition = 'first_only';
    stageFindings.push({
      code: ref.code,
      severity: ref.severity,
      targetKey: ref.targetKey,
      transition,
      detail: ref.detail,
    });
  }

  const allTargets = new Set([...firstByTarget.keys(), ...finalByTarget.keys()]);
  const targetStatusPairs: Array<[CheckStatus | undefined, CheckStatus | undefined]> = [];
  for (const tKey of allTargets) {
    const l1 = firstByTarget.get(tKey);
    const l2 = finalByTarget.get(tKey);
    targetStatusPairs.push([l1 ? collapseStatuses(l1) : undefined, l2 ? collapseStatuses(l2) : undefined]);
  }

  return {
    caseId: spec.id,
    scope,
    firstStageRecorded: true,
    firstScore,
    finalScore,
    stageFindings,
    ruleMetrics: buildMetricsFromStatusPairs(ruleStatusPairs),
    editTargetMetrics: buildMetricsFromStatusPairs(targetStatusPairs),
  };
}
