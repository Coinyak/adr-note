import type { AdrCase, PairEval, ReportConfig, UserRefItem } from '../types/adr';
import { extractWhoKey, reconcileOpinionCausality } from '../domain/evalChecklist';
import { gradeText, isOffTablePair, needsGradeCheck, representativeNote, representativePair } from '../domain/gradeStatus';
import { citationText } from '../domain/labelQuote';
import { extractExplicitOpinionWhoKey } from '../domain/opinionGradeContext';
import { verifyTier1GuidelineAudit } from '../domain/verification/guidelineAudit';
import { buildPatientMeasureGrounding, deriveKnownDrugs, validatePatientNumericFields } from '../domain/verification/numericEvidence';
import { externalEvidenceTextsFrom, verifyNumericFormulationGuard } from '../domain/verification/numericGuard';
import type { VerificationViolation } from '../domain/verification/types';
import { resolveEffectiveScaleSummary } from '../domain/scaleTotal';
import { normalizeClarificationQuestions } from './clarification';
import { listedPairEvals, resolveRepresentativePairFacts } from './pairEvaluation';
import { keptWho, resolveDisplayedScaleSummary } from './whoChoice';
import { resolveOriginText } from '../utils/a4Origin';
import { resolveEvalToolSelection } from '../utils/evalToolSelection';
import { isKeptValue, KAERS_TABLE_FIELDS, type KaersField } from '../utils/kaersValues';
import { lltLabel } from '../utils/lltNames';

export interface KaersReportSection {
  /** KAERS 보고 화면의 탭 번호와 이름. */
  title: string;
  text: string;
  copiedMessage: string;
}

export interface KaersReportText {
  sections: KaersReportSection[];
  allText: string;
}

const CELL_LABELS: Record<KaersField, string> = { sae: '중대성', outcome: '회복여부', action: '투여 조치', rechallenge: '재투여 여부' };

/** 선택지로 읽을 수 없는 값이 있는 칸의 이름. */
function unlistedCells(curCase: AdrCase): string {
  const labels = (Object.entries(KAERS_TABLE_FIELDS) as [keyof typeof KAERS_TABLE_FIELDS, readonly KaersField[]][])
    .flatMap(([table, fields]) => curCase[table].flatMap((row) => {
      const cells = row as unknown as Record<string, string | undefined>;
      return fields.filter((field) => isKeptValue(field, cells[field])).map((field) => `${cells.drug || cells.term || ''} ${CELL_LABELS[field]}`);
    }));
  return [...new Set(labels)].join(', ');
}

/** 개수 옆에 한 번에 쓴 양을 함께 적는다. 예: `1 (10mg)`. */
const doseText = ({ dose, doseNote }: { dose: string; doseNote: string }) => [dose, doseNote && `(${doseNote})`].filter(Boolean).join(' ');

/** 현재 보고서를 KAERS 입력 화면의 8개 탭 순서로 옮긴 글. 표와 본문은 바꾸지 않는다. */
export function buildKaersReportText(curCase: AdrCase, reportConfig?: Pick<ReportConfig, 'evalTools'>): KaersReportText {
  const evalTools = resolveEvalToolSelection(reportConfig);
  const metaTxt = curCase.meta.filter((m) => m.v.trim()).map((m) => `${m.k}: ${m.v}`).join(' / ');
  const patientTxt = metaTxt || `${curCase.patientName || '-'} / ${curCase.sexAge || '-'}`;
  const drugTxt =
    [
      ...curCase.suspectRows.map((s) => `[의심약] ${s.drug} | 용량:${doseText(s)} 횟수:${s.freq} 간격:${s.interval} | ${s.startDate}~${s.endDate} | 투여목적:${lltLabel(curCase, s.indication, s.meddraCode)} | 조치:${s.action} | 재투여:${s.rechallenge}`),
      ...curCase.concomRows.map((c) => `[병용약] ${c.drug} | ${c.startDate}~${c.endDate} | 투여목적:${lltLabel(curCase, c.indication, c.meddraCode)} | 조치:${c.action}`),
    ].join('\n') || '입력된 의약품 없음';
  const adrTxt =
    curCase.adrRows
      .map((a) => `${lltLabel(curCase, a.term, a.meddra)} | 발현:${a.startDate} 종료:${a.endDate} | 결과:${a.outcome || '미선택'} | 중대성:${a.sae} | 조치:${a.action}`)
      .join('\n') || '입력된 이상반응 없음';
  const validPairEvals = listedPairEvals(curCase);
  const ctcaePart = evalTools.ctcae && curCase.evalSummary.ctcae && curCase.evalSummary.ctcae !== '미평가' ? ` / CTCAE: ${curCase.evalSummary.ctcae}` : '';
  const { aiReview } = curCase.evalSummary;
  const pairLines = validPairEvals
    .map((pe) => {
      const drugLabel = pe.drug?.trim() || '의심약 미지정';
      const ctcaeCell = evalTools.ctcae && pe.ctcae ? ` / CTCAE ${pe.ctcae}` : '';
      const values = [
        evalTools.who ? ['WHO-UMC', pe.who] : null,
        evalTools.kor ? ['한국형', resolveEffectiveScaleSummary(pe.kor, pe.korItems, 'kor', pe.aiKorItems)] : null,
        evalTools.naranjo ? ['Naranjo', resolveEffectiveScaleSummary(pe.naranjo, pe.naranjoItems, 'naranjo', pe.aiNaranjoItems)] : null,
      ].filter((value): value is string[] => value !== null);
      const ungraded = Boolean(aiReview) && values.length > 0 && values.every(([, value]) => value === '미평가');
      const grades = ungraded
        ? gradeText('미평가', aiReview)
        : values.map(([name, value]) => `${name} ${gradeText(value, aiReview)}`).join(' / ');
      return `- ${drugLabel} — ${pe.term}: ${grades}${ctcaeCell}`;
    })
    .join('\n');
  const evalLines = [
    evalTools.who ? `WHO-UMC: ${gradeText(curCase.evalSummary.who, aiReview)}` : '',
    evalTools.kor ? `한국형: ${gradeText(resolveDisplayedScaleSummary(curCase, 'kor'), aiReview)}` : '',
    evalTools.naranjo ? `Naranjo: ${gradeText(resolveDisplayedScaleSummary(curCase, 'naranjo'), aiReview)}` : '',
  ].filter(Boolean).join(' / ');
  const representative = curCase.evalSummary.whoLockedFor ? '' : representativeNote(validPairEvals);
  const evalOpinionTxt = `${evalLines}${ctcaePart}${representative ? ` · ${representative}` : ''}${pairLines ? `\n${pairLines}` : ''}\n\n${curCase.opinion}`;
  const reactionTerms = curCase.adrRows.map((row) => row.term);
  // 허가사항과 해외 라벨은 AI가 고른 문장만 원문 그대로 싣고, 없으면 출처 링크만 남긴다. 논문은 제목에 고른 초록 문장을 붙인다.
  const refsTxt = curCase.evidence.map((e) => (
    `[${e.drug}] ${e.sourceLabel}: ${citationText(e, reactionTerms) || e.url}`
  )).join('\n') || '없음';
  return {
    sections: [
      { title: '탭 1 · 기본 · 보고 정보', text: `제목: ${curCase.title}\n보고일: ${curCase.dateSort}`, copiedMessage: '탭 1 복사됨' },
      { title: '탭 2 · 환자 정보', text: patientTxt, copiedMessage: '탭 2 복사됨' },
      { title: '탭 3 · 의약품 정보', text: drugTxt, copiedMessage: '탭 3 복사됨' },
      { title: '탭 4 · 이상사례 정보', text: adrTxt, copiedMessage: '탭 4 복사됨' },
      { title: '탭 5 · 상세내용', text: curCase.detail, copiedMessage: '상세내용 복사됨' },
      { title: '탭 6~8 · 인과성 · 검토의견', text: evalOpinionTxt, copiedMessage: '검토의견 복사됨' },
      { title: '참고문헌', text: refsTxt, copiedMessage: '참고문헌 복사됨' },
    ],
    allText: [
      `[탭 1 · 기본정보] 제목: ${curCase.title || '-'} / 보고일: ${curCase.dateSort}`,
      `[탭 2 · 환자정보] ${patientTxt}`,
      `[탭 3 · 의약품]\n${drugTxt}`,
      `[탭 4 · 이상사례]\n${adrTxt}`,
      `[탭 5 · 상세내용]\n${curCase.detail}`,
      `[탭 6~8 · 인과성 및 검토의견]\n${evalOpinionTxt}`,
      `[참고문헌]\n${refsTxt}`,
    ].join('\n\n'),
  };
}

function summarizeNumericLabels(
  violations: readonly VerificationViolation[],
  kind: 'opinion' | 'detail' | 'table',
): string {
  const isTable = kind === 'table';
  const labels = Array.from(new Set(
    violations
      .filter((item) => {
        if (item.code !== 'V3') return false;
        const itemKind = item.details?.kind;
        if (isTable) return item.severity === 'error' && (itemKind === 'adr' || itemKind === 'suspect' || itemKind === 'concom');
        return itemKind === kind;
      })
      .map((item) => {
        const rowKey = isTable && typeof item.details?.rowKey === 'string' ? item.details.rowKey.trim() : '';
        const analyte = typeof item.details?.analyte === 'string' ? item.details.analyte.trim() : '';
        const value = typeof item.details?.value === 'string' ? item.details.value.trim() : '';
        const date = typeof item.details?.date === 'string' ? item.details.date.trim() : '';
        return [rowKey, analyte, value || date].filter(Boolean).join(' ');
      })
      .filter(Boolean),
  ));
  return labels.length > 3 ? `${labels.slice(0, 3).join(', ')} 외 ${labels.length - 3}건` : labels.join(', ');
}

function hasCurrentV5Fatal(curCase: AdrCase, activePairs: readonly PairEval[]): boolean {
  // 근거는 표의 쌍에서만 읽는다. 표 밖 쌍의 등급은 대조할 행이 없으므로 의견 판정만 한다.
  const resolved = resolveRepresentativePairFacts(curCase, activePairs.filter((pair) => !isOffTablePair(pair)));
  const overall = representativePair(activePairs);
  const offTableGrade = Boolean(overall && isOffTablePair(overall));
  if (!resolved) return false;
  const { pair: repPair, facts, authoritativeFacts } = resolved;
  // 재투여 근거는 대표 쌍의 약에 적힌 것만 본다.
  const ownRows = curCase.suspectRows.filter((row) => !repPair || row.drug.trim() === repPair.drug.trim());
  const ownPairs = repPair ? [repPair] : activePairs;
  const validCaseLock = activePairs.length > 0
    ? Boolean(keptWho(curCase.evalSummary, activePairs).whoLockedFor)
    : Boolean(curCase.evalSummary.whoLockedFor);
  const isManuallyLocked = validCaseLock || Boolean(repPair?.whoLocked);
  const lockedKey = isManuallyLocked ? extractWhoKey(curCase.evalSummary.who) : null;
  if (!offTableGrade && !isManuallyLocked && curCase.evalSummary.who && curCase.evalSummary.who !== '미평가') {
    const gradeFatal = verifyTier1GuidelineAudit({
      facts,
      authoritativeFacts,
      suspectRows: ownRows,
      aiPairs: ownPairs,
      aiWho: curCase.evalSummary.who,
    }).violations.some((item) => item.code === 'V5' && item.severity === 'error');
    // 같은 대표 쌍의 같은 등급에 확인 안내가 이미 있을 때만 겹쳐 알리지 않는다. 소유 쌍을 모르면 남긴다.
    const noticed = repPair && needsGradeCheck(repPair) && extractWhoKey(repPair.who) === extractWhoKey(curCase.evalSummary.who);
    if (gradeFatal && !noticed) return true;
  }
  const opinionWhoKey = extractExplicitOpinionWhoKey(curCase.opinion);
  if (!opinionWhoKey) return false;
  const opinionFatal = verifyTier1GuidelineAudit({
    facts,
    authoritativeFacts,
    suspectRows: ownRows,
    aiPairs: ownPairs,
    opinion: curCase.opinion,
  }).violations.some((item) => item.code === 'V5' && item.severity === 'error');
  if (!opinionFatal) return false;
  if (lockedKey && opinionWhoKey === lockedKey) return false;
  return true;
}

/**
 * 복사하기 전에 확인할 미확정 항목.
 * 메모리 검증 요약(`reviewVerification`)은 문서 수정·재열람 시 어긋나므로 재사용하지 않고,
 * 현재 문서(`curCase`)만으로 V3·V5를 일관되게 판정한다.
 */
export function kaersCopyWarnings(
  curCase: AdrCase,
  userRefs?: ReadonlyArray<Pick<UserRefItem, 'summary'>>,
): string[] {
  const hasOpenAttribution = normalizeClarificationQuestions(curCase.editQuestionItems, curCase.editQuestions).some((q) =>
    q.slot === 'attribution'
    && q.status !== 'answered'
    && q.status !== 'unknown'
    && q.status !== 'not_applicable'
    && !q.resolved);
  const hasUnknownSae = curCase.adrRows.some((row) => !row.sae.trim() || (!isKeptValue('sae', row.sae) && /미상|모름|확인\s*필요/.test(row.sae)));
  const unlisted = unlistedCells(curCase);
  const activePairs = listedPairEvals(curCase);
  const bothUnchecked = activePairs.filter((pe) => needsGradeCheck(pe) && Boolean(pe.scaleConflict));
  const whoUnchecked = activePairs.filter((pe) => needsGradeCheck(pe) && !pe.scaleConflict);
  const scaleUnchecked = activePairs.filter((pe) => !needsGradeCheck(pe) && Boolean(pe.scaleConflict));
  const originText = resolveOriginText(curCase, 2);
  let opinionNumericSummary = '';
  let detailNumericSummary = '';
  let tableNumericSummary = '';
  let measureSummary = '';
  if (originText) {
    const externalEvidenceTexts = externalEvidenceTextsFrom(curCase.evidence, userRefs);
    const knownDrugs = deriveKnownDrugs([...curCase.suspectRows, ...curCase.concomRows]);
    const detailToCheck = curCase.detail.trim() && curCase.detail.trim() !== originText.trim()
      ? curCase.detail
      : undefined;
    const v3 = verifyNumericFormulationGuard({
      rawText: originText,
      confirmed: curCase,
      externalEvidenceTexts,
      opinion: curCase.opinion || undefined,
      detail: detailToCheck,
      knownDrugs,
    });
    const tableV3 = verifyNumericFormulationGuard({
      rawText: originText,
      confirmed: undefined,
      externalEvidenceTexts,
      adrRows: curCase.adrRows,
      suspectRows: curCase.suspectRows,
      concomRows: curCase.concomRows,
      knownDrugs,
    });
    opinionNumericSummary = summarizeNumericLabels(v3.violations, 'opinion');
    detailNumericSummary = summarizeNumericLabels(v3.violations, 'detail');
    tableNumericSummary = summarizeNumericLabels(tableV3.violations, 'table');
    const metaValue = (key: string) => curCase.meta.find((item) => item.k === key)?.v;
    measureSummary = validatePatientNumericFields(
      { weight: metaValue('체중'), height: metaValue('키') }, buildPatientMeasureGrounding(originText), originText,
    ).warnings.join(' ');
  }
  const hasV5Fatal = hasCurrentV5Fatal(curCase, activePairs);
  const opinionWhoMismatch = Boolean(
    curCase.opinion.trim()
    && curCase.evalSummary.who
    && curCase.evalSummary.who !== '미평가'
    && reconcileOpinionCausality(curCase.opinion, curCase.evalSummary).conflicts.some((item) => item.field === 'who'),
  );
  return [
    hasOpenAttribution ? '의심약 역할 미확인 질문이 남아 있습니다' : '',
    hasUnknownSae ? 'SAE(중대성) 미확인 이상반응이 있습니다' : '',
    unlisted ? `KAERS 선택지 밖 문구 유지(${unlisted})` : '',
    bothUnchecked.length > 0 ? bothUnchecked.map((pe) => `WHO-UMC 등급을 확인할 쌍이 있습니다(${pe.term}) · 척도·표 확인: ${pe.scaleConflict}`).join(' / ') : '',
    whoUnchecked.length > 0 ? `WHO-UMC 등급을 확인할 쌍이 있습니다(${whoUnchecked.map((pe) => pe.term).join(', ')})` : '',
    scaleUnchecked.length > 0 ? `척도·표 확인이 필요한 쌍이 있습니다(${scaleUnchecked.map((pe) => `${pe.term}: ${pe.scaleConflict}`).join(', ')})` : '',
    opinionWhoMismatch ? '검토의견의 WHO-UMC 등급이 평가표 등급과 다릅니다' : '',
    opinionNumericSummary ? `검토의견에 원문 대조가 필요한 수치가 있습니다(${opinionNumericSummary})` : '',
    detailNumericSummary ? `상세내용에 원문 대조가 필요한 수치가 있습니다(${detailNumericSummary})` : '',
    tableNumericSummary ? `표에 원문 대조가 필요한 수치가 있습니다(${tableNumericSummary})` : '',
    measureSummary,
    hasV5Fatal ? 'V5 치명 검증 오류가 남아 있습니다' : '',
  ].filter(Boolean);
}
