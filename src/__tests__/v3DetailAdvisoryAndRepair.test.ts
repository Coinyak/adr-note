import { describe, expect, test } from 'vitest';
import { createBlankCase, DEFAULT_REPORT_CONFIG } from '../data/seedCases';
import { parseAdrUpdateResponse } from '../domain/adrUpdate';
import { runCrossVerification } from '../domain/verification/crossVerify';
import { buildPatientMeasureGrounding, validatePatientNumericFields } from '../domain/verification/numericEvidence';
import { verifyNumericFormulationGuard } from '../domain/verification/numericGuard';
import { quarantineStructuredRows } from '../domain/verification/numericQuarantine';
import type { AdrCase, StructuredProposal } from '../types/adr';
import { runLongEmrPipeline } from '../workspace/ai/longEmrPipeline';
import { sanitizeNumericParsedReview, type ParsedReview } from '../workspace/ai/reviewReplySpans';
import { runTargetedRepair } from '../workspace/ai/targetedRepair';
import { guardProposalNumeric } from '../workspace/proposalNumericGuard';
import { applyParsedReview } from '../workspace/reviewResult';

const BASE_RAW = '2026-12-01 합성약 A 10mg 투여. 2026-12-02 발진 발생. 2026-12-03 ANC 420/µL 확인. 체중 62kg.';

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

const v3Errors = (input: Parameters<typeof verifyNumericFormulationGuard>[0]) =>
  verifyNumericFormulationGuard(input).violations.filter((item) => item.code === 'V3' && item.severity === 'error');

describe('합의된 파서 결함 5종: 정상값 인정 + 참고범위·허구값·타 약물·신장 오탐 차단', () => {
  test('1) 약물 농도표 혼합 범위·단위 셀(10~20 ug/mL)에서 측정값 34.6만 인정하고 범위 10·20과 허구 99.9는 차단한다', () => {
    for (const rawText of [
      'Vancomycin trough\t10~20 ug/mL\t34.6',
      '| Vancomycin trough | 10~20 ug/mL | 34.6 |',
      '항목\t참고치\t결과\nVancomycin trough\t10~20 ug/mL\t34.6',
    ]) {
      for (const field of ['opinion', 'detail'] as const) {
        expect(v3Errors({
          rawText,
          [field]: 'Vancomycin 농도 34.6 ug/mL가 확인되었다.',
          knownDrugs: ['Vancomycin'],
        }), `${rawText} (${field} 34.6)`).toEqual([]);

        for (const bad of ['20 ug/mL', '10 ug/mL', '99.9 ug/mL']) {
          const result = verifyNumericFormulationGuard({
            rawText,
            [field]: `Vancomycin 농도 ${bad}가 확인되었다.`,
            knownDrugs: ['Vancomycin'],
          });
          expect(
            result.violations.some((item) => item.severity === 'error' && item.details?.reason === 'dosage'),
            `${rawText} (${field} ${bad})`,
          ).toBe(true);
        }
      }
    }
  });

  test('2) 분수 바이알·정제는 해당 약의 실투여 파생 용량만 인정하고 다른 약·허구 용량은 차단한다', () => {
    const rawText = 'Vancomycin 1g IV 0.5 via\nOtherMed 500mg';
    const knownDrugs = ['Vancomycin', 'OtherMed'];

    for (const ok of ['Vancomycin 0.5g 투여함.', 'Vancomycin 500mg 투여함.']) {
      expect(v3Errors({ rawText, opinion: ok, knownDrugs }), ok).toEqual([]);
      expect(v3Errors({ rawText, detail: ok, knownDrugs }), ok).toEqual([]);
    }
    for (const bad of ['Vancomycin 0.7g 투여함.', 'OtherMed 1g 투여함.']) {
      expect(v3Errors({ rawText, opinion: bad, knownDrugs }).some((item) => item.details?.reason === 'dosage'), bad).toBe(true);
    }

    const halfTab = '합성약 A 100mg PO 1/2T';
    expect(v3Errors({ rawText: halfTab, opinion: '합성약 A 50mg 투여.', knownDrugs: ['합성약 A'] })).toEqual([]);
    expect(v3Errors({ rawText: halfTab, opinion: '합성약 A 75mg 투여.', knownDrugs: ['합성약 A'] }).some((item) => item.details?.reason === 'dosage')).toBe(true);
  });

  test('3) LDL Cholesterol 표(날짜 머리글 유무 모두)에서 측정값 100·118만 인정하고 참고치 0·99와 허구 215는 차단한다', () => {
    for (const rawText of [
      'LDL Cholesterol\t0~99 mg/dL\t100\t118',
      '검사명\t참고치\t2026-12-01\t2026-12-05\nLDL Cholesterol\t0~99 mg/dL\t100\t118',
    ]) {
      for (const field of ['opinion', 'detail'] as const) {
        expect(v3Errors({ rawText, [field]: 'LDL 100 mg/dL에서 118 mg/dL로 확인됨.' }), `${rawText} (${field} ok)`).toEqual([]);
        for (const bad of ['LDL 0 mg/dL', 'LDL 99 mg/dL', 'LDL 215 mg/dL']) {
          const result = verifyNumericFormulationGuard({ rawText, [field]: `${bad} 확인됨.` });
          expect(result.violations.some((item) => item.details?.analyte === 'LDL'), `${rawText} (${field} ${bad})`).toBe(true);
          if (field === 'detail') {
            expect(result.violations.some((item) => item.severity === 'error' && item.details?.analyte === 'LDL'), `${rawText} (detail error ${bad})`).toBe(true);
          } else {
            expect(result.violations.some((item) => item.severity === 'error' && item.details?.analyte === 'LDL'), `${rawText} (opinion error ${bad})`).toBe(true);
          }
        }
      }
    }
  });

  test('4) 쌍별 슬래시 검사값 AST/ALT 30/31 U에서 각 항목의 실제 값만 인정하고 교차·반전 값을 차단한다', () => {
    const rawText = 'AST/ALT 30/31 U';
    for (const ok of ['ALT 31 U 확인됨.', 'AST 30 U 확인됨.', 'AST/ALT 30/31 U 확인됨.']) {
      expect(v3Errors({ rawText, detail: ok }), ok).toEqual([]);
      expect(v3Errors({ rawText, opinion: ok }), ok).toEqual([]);
    }
    for (const bad of ['ALT 30 U 확인됨.', 'AST 31 U 확인됨.', 'AST/ALT 31/30 U 확인됨.']) {
      expect(v3Errors({ rawText, detail: bad }).some((item) => item.details?.reason === 'contradiction'), bad).toBe(true);
      expect(v3Errors({ rawText, opinion: bad }).some((item) => item.details?.reason === 'contradiction'), bad).toBe(true);
    }
  });

  test('5) 피부 병변 cm는 환자 신장으로 오인하지 않고 허구 신장 2cm·180cm는 차단하며 정상 165cm는 유지한다', () => {
    expect(v3Errors({ rawText: '피부 병변 20mm 관찰됨.', detail: '피부 병변 2cm 관찰됨.' })).toEqual([]);
    expect(v3Errors({ rawText: '피부 병변 2cm 관찰됨.', detail: '환자 신장 2cm로 기재됨.' }).some((item) => item.details?.reason === 'measure')).toBe(true);
    expect(v3Errors({ rawText: '피부 병변 35cm 관찰됨.', detail: '환자 신장 35cm로 기재됨.' }).some((item) => item.details?.reason === 'measure')).toBe(true);
    expect(v3Errors({ rawText: '체중 62kg, 신장 165cm.', detail: '신장 180cm로 기재됨.' }).some((item) => item.details?.reason === 'measure')).toBe(true);
    expect(v3Errors({ rawText: '체중 62kg, 신장 165cm.', detail: '신장 165cm로 확인됨.' })).toEqual([]);

    const lesionOnly = '피부 병변 2cm 관찰됨.';
    const patientBad: Record<string, unknown> = { height: '2cm' };
    const checkedBad = validatePatientNumericFields(patientBad, buildPatientMeasureGrounding(lesionOnly), lesionOnly);
    expect(checkedBad.cleared).toBe(false);
    expect(checkedBad.warnings.length).toBeGreaterThan(0);
    expect(patientBad.height).toBe('2cm');

    const heightOk = '체중 62kg, 신장 165cm.';
    const patientGood: Record<string, unknown> = { height: '165cm' };
    const checkedGood = validatePatientNumericFields(patientGood, buildPatientMeasureGrounding(heightOk), heightOk);
    expect(checkedGood.cleared).toBe(false);
    expect(patientGood.height).toBe('165cm');
  });
});

describe('B2·B3 회귀 방지 및 유지 항목(Step C detail 수리 · crossVerify error 기준)', () => {
  test('B2: 원문에 없는 ALT 713은 detail·revisedDetail에서 error로 차단되고 자동 반영되지 않는다', async () => {
    const rawEmr = '외래경과 작성과: 피부과\n2026-12-01 합성약 A 10mg 투여.\n다음 날 발진 발생.\nANC 420/µL 확인. 체중 62kg.';
    const forgedDetail = '합성약 A 10mg 투여 후 발진 발생. ALT 713 U/L로 상승했다.';

    const guard = verifyNumericFormulationGuard({ rawText: rawEmr, detail: forgedDetail, revisedDetail: forgedDetail });
    expect(guard.violations.some((item) => item.severity === 'error')).toBe(true);
    expect(guard.violations.every((item) => item.severity === 'error' && item.details?.reason === 'missing_evidence')).toBe(true);

    const parsedReply = parseAdrUpdateResponse(`\`\`\`adr-update\n${JSON.stringify({ detail: forgedDetail, revisedDetail: forgedDetail, opinion: '발진.' })}\n\`\`\``);
    expect(parsedReply.ok).toBe(true);
    if (!parsedReply.ok) return;
    const sanitized = sanitizeNumericParsedReview(parsedReply as ParsedReview, guard.violations);
    expect(sanitized.data.detail).toBe(forgedDetail);
    expect(sanitized.data.revisedDetail).toBe(forgedDetail);

    const applied = applyParsedReview({
      working: caseWithRaw(rawEmr),
      parsed: sanitized,
      sourceDetail: rawEmr,
      sourceRawEmr: rawEmr,
      reportProgress: () => undefined,
    });
    expect(applied.detailCandidate).toBe(forgedDetail);

    const proposal: StructuredProposal = {
      id: 'sp_detail_alt',
      kind: 'detail',
      label: '본문 정리 제안',
      summary: '허구 수치',
      payload: { revisedDetail: forgedDetail },
      applied: false,
    };
    expect(guardProposalNumeric(caseWithRaw(rawEmr), proposal).blocked).toBe(true);

    const output = await runLongEmrPipeline({
      rawEmr,
      caseId: 'detail_forged_hold',
      reportConfig: DEFAULT_REPORT_CONFIG,
      detailDistill: true,
      skipLiterature: true,
      enableChunkMap: false,
      callAi: async (_prompt, { stage }) => {
        if (stage === 'extract') return STEP_A_REPLY;
        return JSON.stringify({
          opinion: '합성약 A 투여 후 발진이 발생했다.',
          detail: forgedDetail,
          causality: { who: 'Possible (가능함)', pairs: [{ term: '발진', drug: '합성약 A', who: 'Possible (가능함)' }] },
        });
      },
    });
    expect(output.repairCalls).toBe(0);
    expect(output.detail).toBe(forgedDetail);
    expect(output.violations.some((v) => v.code === 'V3' && v.severity === 'error' && v.details?.kind === 'detail')).toBe(true);
  });

  test('B3: 수리 중 원문에 없는 ALT 713을 새로 추가하면 수리 결과를 거절하고 기존 오류를 보류한다', async () => {
    const initialDetail = '합성약 A 10mg 투여 후 발진 발생. ANC 210/µL 확인.';
    const badRepairDetail = '합성약 A 10mg 투여 후 발진 발생. ANC 420/µL 확인. ALT 713 U/L 상승.';
    const initialViolations = verifyNumericFormulationGuard({ rawText: BASE_RAW, detail: initialDetail }).violations;
    const repaired = await runTargetedRepair({
      input: { stage: 'C', violations: initialViolations, rows: { adrRows: [], suspectRows: [], concomRows: [] }, detail: initialDetail },
      initial: { detail: initialDetail },
      repair: async () => ({ detail: badRepairDetail }),
      verify: (candidate) => verifyNumericFormulationGuard({ rawText: BASE_RAW, detail: candidate.detail }).violations,
    });
    expect(repaired.rejectedReason).toBe('new_error_introduced');
    expect(repaired.result.detail).toBe(initialDetail);

    const output = await runLongEmrPipeline({
      rawEmr: BASE_RAW,
      caseId: 'detail_repair_new_error',
      reportConfig: DEFAULT_REPORT_CONFIG,
      detailDistill: true,
      skipLiterature: true,
      enableChunkMap: false,
      callAi: async (_prompt, { stage }) => {
        if (stage === 'extract') return STEP_A_REPLY;
        if (stage === 'repair') {
          return JSON.stringify({
            opinion: '합성약 A 투여 후 발진이 발생했다.',
            detail: badRepairDetail,
            causality: { who: 'Possible (가능함)', pairs: [{ term: '발진', drug: '합성약 A', who: 'Possible (가능함)' }] },
          });
        }
        return JSON.stringify({
          opinion: '합성약 A 투여 후 발진이 발생했다.',
          detail: initialDetail,
          causality: { who: 'Possible (가능함)', pairs: [{ term: '발진', drug: '합성약 A', who: 'Possible (가능함)' }] },
        });
      },
    });
    expect(output.repairCalls).toBe(0);
    expect(output.detail).toBe(initialDetail);
    expect(output.violations.some((v) => v.code === 'V3' && v.severity === 'error' && v.details?.kind === 'detail')).toBe(true);
  });

  test('유지: Step C 수리 프롬프트에 detail이 포함되어 ANC 240을 420으로 교정하고 crossVerify는 error만 집계한다', async () => {
    const wrongDetail = '합성약 A 10mg 투여 후 발진 발생. ANC 240/µL 확인됨.';
    const fixedDetail = '합성약 A 10mg 투여 후 발진 발생. ANC 420/µL 확인됨.';
    let repairPrompt = '';
    const output = await runLongEmrPipeline({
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
    expect(output.repairCalls).toBe(0);
    expect(repairPrompt).toBe('');
    expect(output.detail).toBe(wrongDetail);
    expect(output.violations.some((v) => v.code === 'V3' && v.severity === 'error')).toBe(true);

    // opinion의 missing_evidence는 warning이므로 error는 없다.
    const warnOnly = runCrossVerification({
      caseData: caseWithRaw(BASE_RAW),
      opinion: 'ALT 512 U/L 확인 필요.',
      detail: '합성약 A 투여 후 발진 발생.',
    });
    expect(warnOnly.violations.some((item) => item.severity === 'error')).toBe(false);

    // detail의 missing_evidence는 error이므로 error가 있다.
    const detailError = runCrossVerification({
      caseData: caseWithRaw(BASE_RAW),
      opinion: '합성약 A 투여 후 발진 발생.',
      detail: 'ALT 512 U/L 확인됨.',
    });
    expect(detailError.violations.some((item) => item.severity === 'error')).toBe(true);

    // 표 행의 missing_evidence도 계속 error로 탐지하되 이전 값이 없으면 칸은 지우지 않는다.
    const rows = { adrRows: [{ term: '발진', timeNote: 'ALT 512 U/L', outcome: '회복중' }], suspectRows: [], concomRows: [] };
    const tableGuard = verifyNumericFormulationGuard({ rawText: BASE_RAW, adrRows: rows.adrRows });
    expect(tableGuard.violations.some((v) => v.code === 'V3' && v.severity === 'error')).toBe(true);
    const cleaned = quarantineStructuredRows(rows, tableGuard.violations);
    expect(cleaned.rows.adrRows[0].timeNote).toBe('ALT 512 U/L');
    expect(cleaned.quarantined).toEqual([]);
  });
});
