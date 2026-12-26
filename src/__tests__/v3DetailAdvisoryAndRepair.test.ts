import { describe, expect, test } from 'vitest';
import { createBlankCase, DEFAULT_REPORT_CONFIG } from '../data/seedCases';
import { runCrossVerification } from '../domain/verification/crossVerify';
import { verifyNumericFormulationGuard } from '../domain/verification/numericGuard';
import { quarantineStructuredRows } from '../domain/verification/numericQuarantine';
import type { AdrCase, StructuredProposal } from '../types/adr';
import type { ParsedReview } from '../workspace/ai/reviewReplySpans';
import { sanitizeNumericParsedReview } from '../workspace/ai/reviewReplySpans';
import { runLongEmrPipeline } from '../workspace/ai/longEmrPipeline';
import type { ReviewVerificationSummary } from '../workspace/ai/reviewVerification';
import { kaersCopyWarnings } from '../workspace/kaersReportText';
import { guardProposalNumeric } from '../workspace/proposalNumericGuard';

const BASE_RAW = '2026-12-01 합성약 A 10mg 투여. 2026-12-02 발진 발생. 2026-12-03 ANC 420/µL 확인. 체중 62kg.';
const BASE_DETAIL = '합성약 A 10mg 투여 후 2026-12-02 발진이 발생했다. 참고로 Hb 12.0~16.0 g/dL, ALT 512 U/L 확인 필요.';

const STEP_A_REPLY = JSON.stringify({
  adrRows: [{
    term: '발진',
    startDate: '2026-12-02',
    endDate: '',
    outcome: '회복중',
    sae: '비중대',
    action: '',
    evidenceSpans: [{ spanId: 'S0001', quote: '발진 발생' }],
  }],
  suspectRows: [{
    drug: '합성약 A',
    dose: '10mg',
    startDate: '2026-12-01',
    endDate: '',
    indication: '',
    action: '',
    rechallenge: '',
    evidenceSpans: [{ spanId: 'S0001', quote: '합성약 A 10mg 투여' }],
  }],
  concomRows: [],
  pairEvals: [{ term: '발진', drug: '합성약 A' }],
  clinicalReasoning: { onset: '투여 다음 날 발진' },
  questions: [],
});

const caseWithRaw = (rawEmr: string, over: Partial<AdrCase> = {}): AdrCase => ({
  ...createBlankCase(),
  id: 'case_detail_v3',
  isBlank: false,
  rawEmr,
  detail: rawEmr,
  ...over,
});

describe('정상 상세내용의 미발견 수치는 보류·재요청 없이 확인 안내로 남긴다', () => {
  test('detail·revisedDetail의 missing_evidence는 warning이고 needsTargetedRepair가 false다', () => {
    const guardDetail = verifyNumericFormulationGuard({ rawText: BASE_RAW, detail: BASE_DETAIL });
    expect(guardDetail.needsTargetedRepair).toBe(false);
    const detailV3 = guardDetail.violations.filter((item) => item.code === 'V3' && item.details?.kind === 'detail');
    expect(detailV3.length).toBeGreaterThanOrEqual(2);
    expect(detailV3.every((item) => item.severity === 'warning' && item.details?.reason === 'missing_evidence')).toBe(true);
    expect(detailV3.every((item) => item.message.includes('원문에서 찾지 못했습니다'))).toBe(true);

    const guardRevised = verifyNumericFormulationGuard({ rawText: BASE_RAW, revisedDetail: BASE_DETAIL });
    expect(guardRevised.needsTargetedRepair).toBe(false);
    expect(guardRevised.violations.every((item) => item.severity === 'warning')).toBe(true);

    const cross = runCrossVerification({
      caseData: caseWithRaw(BASE_RAW),
      detail: BASE_DETAIL,
      opinion: '합성약 A 투여 후 발진이 발생했다.',
    });
    expect(cross.needsTargetedRepair).toBe(false);
  });

  test('장문 파이프라인은 미발견 수치만 있는 상세내용에 대해 재요청·보류하지 않는다', async () => {
    const output = await runLongEmrPipeline({
      rawEmr: BASE_RAW,
      caseId: 'detail_advisory_keep',
      reportConfig: DEFAULT_REPORT_CONFIG,
      detailDistill: true,
      skipLiterature: true,
      enableChunkMap: false,
      callAi: async (_prompt, { stage }) => {
        if (stage === 'extract') return STEP_A_REPLY;
        return JSON.stringify({
          opinion: '합성약 A 투여 후 발진이 발생했다.',
          detail: BASE_DETAIL,
          causality: { who: 'Possible (가능함)', pairs: [{ term: '발진', drug: '합성약 A', who: 'Possible (가능함)' }] },
        });
      },
    });
    expect(output.repairCalls).toBe(0);
    expect(output.detail).toBe(BASE_DETAIL);
    expect(output.numericHold?.detail).toBeUndefined();
    const detailV3 = output.violations.filter((item) => item.code === 'V3' && item.details?.kind === 'detail');
    expect(detailV3.length).toBeGreaterThanOrEqual(2);
    expect(detailV3.every((item) => item.severity === 'warning' && item.details?.reason === 'missing_evidence')).toBe(true);
  });

  test('단문 sanitize 및 제안 적용 가드도 미발견 수치만 있는 detail·revisedDetail을 보류하지 않는다', () => {
    const guard = verifyNumericFormulationGuard({
      rawText: BASE_RAW,
      detail: BASE_DETAIL,
      revisedDetail: BASE_DETAIL,
    });
    const parsed = {
      ok: true,
      warnings: [],
      cleanReply: '',
      data: { detail: BASE_DETAIL, revisedDetail: BASE_DETAIL },
    } as unknown as ParsedReview;
    const sanitized = sanitizeNumericParsedReview(parsed, guard.violations);
    expect(sanitized.data.detail).toBe(BASE_DETAIL);
    expect(sanitized.data.revisedDetail).toBe(BASE_DETAIL);

    const proposal: StructuredProposal = {
      id: 'sp_detail_advisory',
      kind: 'detail',
      label: '본문 정리 제안',
      summary: '정리본',
      payload: { revisedDetail: BASE_DETAIL },
      applied: false,
    };
    const checked = guardProposalNumeric(caseWithRaw(BASE_RAW), proposal);
    expect(checked.blocked).toBe(false);
  });

  test('kaersCopyWarnings는 현재 문서의 상세내용 V3 경고도 복사 전 확인에 포함한다', () => {
    const curCase = caseWithRaw(BASE_RAW, {
      id: 'case_detail_warn',
      adrRows: [{
        term: '발진', meddra: '', startDate: '2026-12-02', endDate: '', timeNote: '',
        outcome: '회복됨', sae: '비중대', action: '',
      }],
    });
    const summary: ReviewVerificationSummary = {
      caseId: 'case_detail_warn',
      source: 'decomposed',
      violations: [
        { code: 'V3', severity: 'warning', message: '의견 미발견', details: { kind: 'opinion', analyte: 'ALT', value: '512u/l', reason: 'missing_evidence' } },
        { code: 'V3', severity: 'warning', message: '상세 미발견', details: { kind: 'detail', analyte: 'Hb', value: '12g/dl', reason: 'missing_evidence' } },
        { code: 'V3', severity: 'warning', message: '상세 중복', details: { kind: 'detail', analyte: 'Hb', value: '12g/dl', reason: 'missing_evidence' } },
        { code: 'V3', severity: 'warning', message: '상세 미발견', details: { kind: 'detail', analyte: 'AST', value: '90u/l', reason: 'missing_evidence' } },
        { code: 'V3', severity: 'warning', message: '상세 미발견', details: { kind: 'detail', analyte: 'Cr', value: '2.1mg/dl', reason: 'missing_evidence' } },
        { code: 'V3', severity: 'warning', message: '상세 미발견', details: { kind: 'detail', analyte: 'CK', value: '300u/l', reason: 'missing_evidence' } },
      ],
      comparisonCards: [],
      questions: [],
      repullHits: [],
      blockedRowKeys: [],
      causalityConflicts: [],
    };
    const warnings = kaersCopyWarnings(curCase, summary);
    expect(warnings).toContain('검토의견에 원문 대조가 필요한 수치가 있습니다(ALT 512u/l)');
    expect(warnings).toContain('상세내용에 원문 대조가 필요한 수치가 있습니다(Hb 12g/dl, AST 90u/l, Cr 2.1mg/dl 외 1건)');
    expect(kaersCopyWarnings(curCase, { ...summary, caseId: 'other_case' })).not.toEqual(
      expect.arrayContaining([expect.stringContaining('원문 대조가 필요한 수치')]),
    );
  });
});

describe('반례: 실제 모순·용량·제형·체중 오류와 표 미발견 수치는 계속 차단한다', () => {
  test('detail의 실제 ANC 모순은 error로 차단되고 Step C 수리 프롬프트에 detail이 포함된다', async () => {
    const wrongDetail = '합성약 A 10mg 투여 후 발진 발생. ANC 240/µL 확인됨.';
    const fixedDetail = '합성약 A 10mg 투여 후 발진 발생. ANC 420/µL 확인됨.';
    const guard = verifyNumericFormulationGuard({ rawText: BASE_RAW, detail: wrongDetail });
    expect(guard.needsTargetedRepair).toBe(true);
    expect(guard.violations.map((item) => [item.severity, item.details?.reason])).toEqual([['error', 'contradiction']]);

    const proposal: StructuredProposal = {
      id: 'sp_detail_contradict',
      kind: 'detail',
      label: '본문 정리 제안',
      summary: '오류',
      payload: { revisedDetail: wrongDetail },
      applied: false,
    };
    expect(guardProposalNumeric(caseWithRaw(BASE_RAW), proposal).blocked).toBe(true);

    let repairPrompt = '';
    const repaired = await runLongEmrPipeline({
      rawEmr: BASE_RAW,
      caseId: 'detail_repair_ok',
      reportConfig: DEFAULT_REPORT_CONFIG,
      detailDistill: true,
      skipLiterature: true,
      enableChunkMap: false,
      callAi: async (prompt, { stage }) => {
        if (stage === 'extract') return STEP_A_REPLY;
        if (stage === 'repair') {
          repairPrompt = prompt;
          return JSON.stringify({
            opinion: '합성약 A 투여 후 발진이 발생했다.',
            detail: fixedDetail,
            causality: { who: 'Possible (가능함)', pairs: [{ term: '발진', drug: '합성약 A', who: 'Possible (가능함)' }] },
          });
        }
        return JSON.stringify({
          opinion: '합성약 A 투여 후 발진이 발생했다.',
          detail: wrongDetail,
          causality: { who: 'Possible (가능함)', pairs: [{ term: '발진', drug: '합성약 A', who: 'Possible (가능함)' }] },
        });
      },
    });
    expect(repaired.repairCalls).toBe(1);
    expect(repairPrompt).toContain(wrongDetail);
    expect(repaired.detail).toBe(fixedDetail);
    expect(repaired.numericHold?.detail).toBeUndefined();

    const failedRepair = await runLongEmrPipeline({
      rawEmr: BASE_RAW,
      caseId: 'detail_repair_hold',
      reportConfig: DEFAULT_REPORT_CONFIG,
      detailDistill: true,
      skipLiterature: true,
      enableChunkMap: false,
      callAi: async (_prompt, { stage }) => {
        if (stage === 'extract') return STEP_A_REPLY;
        return JSON.stringify({
          opinion: '합성약 A 투여 후 발진이 발생했다.',
          detail: wrongDetail,
          causality: { who: 'Possible (가능함)', pairs: [{ term: '발진', drug: '합성약 A', who: 'Possible (가능함)' }] },
        });
      },
    });
    expect(failedRepair.repairCalls).toBe(1);
    expect(failedRepair.detail).toBe('');
    expect(failedRepair.numericHold?.detail).toBe(wrongDetail);
  });

  test('detail에 없는 용량·제형·체중은 계속 error로 보류·차단된다', () => {
    for (const badDetail of [
      '합성약 A 500mg 투여 후 발진 발생.',
      '합성약 A 서방정 투여 후 발진 발생.',
      '체중 99kg 환자에게 합성약 A 10mg 투여 후 발진 발생.',
    ]) {
      const guard = verifyNumericFormulationGuard({
        rawText: BASE_RAW,
        detail: badDetail,
        suspectRows: [{ drug: '합성약 A' }],
      });
      expect(guard.violations.some((item) => item.severity === 'error'), badDetail).toBe(true);
      const parsed = {
        ok: true,
        warnings: [],
        cleanReply: '',
        data: { detail: badDetail },
      } as unknown as ParsedReview;
      expect(sanitizeNumericParsedReview(parsed, guard.violations).data.detail, badDetail).toBeUndefined();
      const proposal: StructuredProposal = {
        id: 'sp_detail_bad',
        kind: 'detail',
        label: '본문 정리 제안',
        summary: '오류',
        payload: { revisedDetail: badDetail },
        applied: false,
      };
      const caseWithDrug = caseWithRaw(BASE_RAW, {
        suspectRows: [{
          drug: '합성약 A', kpicQuery: '', dose: '10mg', doseNote: '', freq: '', interval: '',
          startDate: '2026-12-01', endDate: '', indication: '', meddraCode: '', action: '', rechallenge: '', lot: '',
        }],
      });
      expect(guardProposalNumeric(caseWithDrug, proposal).blocked, badDetail).toBe(true);
    }
  });

  test('구조화 표 행(adrRows.timeNote)의 미발견 수치는 계속 error로 격리된다', () => {
    const rows = {
      adrRows: [{ term: '발진', timeNote: 'ALT 512 U/L', outcome: '회복중' }],
      suspectRows: [],
      concomRows: [],
    };
    const guard = verifyNumericFormulationGuard({ rawText: BASE_RAW, adrRows: rows.adrRows });
    expect(guard.violations.some((item) => item.code === 'V3' && item.severity === 'error' && item.details?.reason === 'missing_evidence')).toBe(true);
    const cleaned = quarantineStructuredRows(rows, guard.violations);
    expect(cleaned.rows.adrRows[0].timeNote).toBe('');
    expect(cleaned.quarantined).toHaveLength(1);
  });
});
