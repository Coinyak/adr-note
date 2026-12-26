import { describe, expect, test } from 'vitest';
import { createBlankCase, DEFAULT_REPORT_CONFIG } from '../data/seedCases';
import { indexEmrLocal } from '../domain/emrIndex/index';
import { runLongEmrPipeline } from '../workspace/ai/longEmrPipeline';
import { preserveStepARepairSae } from '../workspace/ai/longEmrPipelineSupport';
import type { AdrRow } from '../types/adr';
import type { VerificationViolation } from '../domain/verification/types';
import { buildParsedReview } from '../workspace/ai/reviewReplySpans';
import { applyParsedReview } from '../workspace/reviewResult';
import { applyCaseCausalityFromFacts } from '../workspace/caseCausality';

const RAW_EMR = [
  '2026-03-01 외래경과\n합성약 A 50mg 경구 투여를 시작함.',
  '2026-03-03 응급실 경과\n전신 발진 발생하여 입원 치료를 시행함. 합성약 A 중단함. 증상 호전 중.',
  '2026-03-05 경과\n전신 발진 추가 호전 보임. 두드러기 병변 관찰됨.',
].join('\n\n');

const DOC = indexEmrLocal(RAW_EMR, 'case_repair_sae');
const SUSPECT_SPAN = DOC.spans.find((span) => span.rawExcerpt.includes('합성약 A 50mg'))!;
const ADR_SPAN = DOC.spans.find((span) => span.rawExcerpt.includes('전신 발진 발생하여 입원 치료를 시행함.'))!;
const LATER_SPAN = DOC.spans.find((span) => span.rawExcerpt.includes('전신 발진 추가 호전 보임.'))!;

function baseAdr(over: Record<string, unknown> = {}) {
  return {
    term: '전신 발진',
    startDate: '2026-03-03',
    endDate: '',
    timeNote: '',
    outcome: '회복중',
    sae: '중대 (입원/연장)',
    action: '',
    evidenceSpans: [{ spanId: ADR_SPAN.spanId, quote: '전신 발진 발생하여 입원 치료를 시행함.' }],
    ...over,
  };
}

function suspectRow(dose: string) {
  return {
    drug: '합성약 A',
    dose,
    doseNote: '',
    freq: '',
    interval: '',
    startDate: '2026-03-01',
    endDate: '2026-03-03',
    indication: '',
    action: '투여중지',
    rechallenge: '재투여하지 않음',
    evidenceSpans: [{ spanId: SUSPECT_SPAN.spanId, quote: '합성약 A 50mg 경구 투여를 시작함.' }],
  };
}

async function runStepARepairScenario(opts: {
  initialAdrRows: Array<Record<string, unknown>>;
  repairedAdrRows: Array<Record<string, unknown>>;
  initialClearedCells?: Array<{ table: string; row: string; field: string }>;
  repairedClearedCells?: Array<{ table: string; row: string; field: string }>;
  reviewInstruction?: string;
}) {
  const output = await runLongEmrPipeline({
    rawEmr: RAW_EMR,
    caseId: 'case_repair_sae',
    doc: DOC,
    reportConfig: DEFAULT_REPORT_CONFIG,
    policy: 'clinical',
    skipLiterature: true,
    enableChunkMap: false,
    reviewInstruction: opts.reviewInstruction,
    callAi: async (_prompt, meta) => {
      if (meta.stage === 'extract') {
        return JSON.stringify({
          adrRows: opts.initialAdrRows,
          suspectRows: [suspectRow('500mg')],
          concomRows: [],
          ...(opts.initialClearedCells ? { clearedCells: opts.initialClearedCells } : {}),
        });
      }
      if (meta.stage === 'repair') {
        return JSON.stringify({
          adrRows: opts.repairedAdrRows,
          suspectRows: [suspectRow('50mg')],
          concomRows: [],
          ...(opts.repairedClearedCells ? { clearedCells: opts.repairedClearedCells } : {}),
        });
      }
      return JSON.stringify({
        opinion: '합성약 A 투여 후 전신 발진이 발생하여 Probable로 평가합니다.',
        causality: {
          who: 'Probable (상당히 확실함)',
          pairs: [{ term: '전신 발진', drug: '합성약 A', who: 'Probable (상당히 확실함)' }],
        },
      });
    },
  });
  const parsed = buildParsedReview(output);
  const working = { ...createBlankCase(), id: 'case_repair_sae', isBlank: false, detail: RAW_EMR, rawEmr: RAW_EMR };
  const applied = parsed
    ? applyParsedReview({
        working,
        parsed,
        sourceDetail: RAW_EMR,
        sourceRawEmr: RAW_EMR,
        reportProgress: () => undefined,
      })
    : null;
  const finalCase = applied
    ? await applyCaseCausalityFromFacts(applied.working, 'clinical', DEFAULT_REPORT_CONFIG, undefined, {
        recomputePairs: !applied.hasNewAiPairs,
      })
    : null;
  return { output, parsed, finalCase };
}

describe('Step A repair 중대성(sae) 보존 회귀', () => {
  test('무관한 의심약 용량 수리에서 유일한 동일 반응·동일 날짜/근거의 유효 sae가 공란이 되면 보존하고 추가 호출은 없다', async () => {
    const { output, finalCase } = await runStepARepairScenario({
      initialAdrRows: [baseAdr({ sae: '중대 (입원/연장)' })],
      repairedAdrRows: [baseAdr({ sae: '' })],
    });
    expect(output.extractCalls).toBe(1);
    expect(output.repairCalls).toBe(1);
    expect(output.opinionCalls).toBe(1);
    expect(output.rows.adrRows[0].sae).toBe('중대 (입원/연장)');
    expect(finalCase?.adrRows[0].sae).toBe('중대 (입원/연장)');
  });

  test('무관한 수리에서 유효 비중대 값도 공란이 되면 보존한다', async () => {
    const { output, finalCase } = await runStepARepairScenario({
      initialAdrRows: [baseAdr({ sae: '비중대' })],
      repairedAdrRows: [baseAdr({ sae: '' })],
    });
    expect(output.rows.adrRows[0].sae).toBe('비중대');
    expect(finalCase?.adrRows[0].sae).toBe('비중대');
  });

  test('최초부터 미확인 빈칸인 sae는 수리 후에도 빈칸을 유지하며 임의로 비중대나 중대로 채우지 않는다', async () => {
    const { output, finalCase } = await runStepARepairScenario({
      initialAdrRows: [baseAdr({ sae: '' })],
      repairedAdrRows: [baseAdr({ sae: '' })],
    });
    expect(output.rows.adrRows[0].sae).toBe('');
    expect(finalCase?.adrRows[0].sae).toBe('');
  });

  test('수리 응답이 명시적으로 다른 유효 값을 적으면 기존 값으로 덮어쓰지 않는다', async () => {
    const { output, finalCase } = await runStepARepairScenario({
      initialAdrRows: [baseAdr({ sae: '중대 (입원/연장)' })],
      repairedAdrRows: [baseAdr({ sae: '비중대' })],
    });
    expect(output.rows.adrRows[0].sae).toBe('비중대');
    expect(finalCase?.adrRows[0].sae).toBe('비중대');
  });

  test('수리 응답이 비어 있지 않은 무효 표현을 적으면 기존 유효 값을 오이식하지 않는다', async () => {
    const { output, parsed, finalCase } = await runStepARepairScenario({
      initialAdrRows: [baseAdr({ sae: '중대 (입원/연장)' })],
      repairedAdrRows: [baseAdr({ sae: '판단 보류' })],
    });
    expect(output.rows.adrRows[0].sae).toBe('판단 보류');
    expect(parsed?.warnings.some((warning) => warning.includes('중대성("판단 보류")'))).toBe(true);
    expect(finalCase?.adrRows[0].sae).toBe('');
  });

  test('최초 sae가 무효한 자유 표기였다면 수리 공란에 이식하지 않는다', async () => {
    const { output, finalCase } = await runStepARepairScenario({
      initialAdrRows: [baseAdr({ sae: '중대 (입원하지 않음)' })],
      repairedAdrRows: [baseAdr({ sae: '' })],
    });
    expect(output.rows.adrRows[0].sae).toBe('');
    expect(finalCase?.adrRows[0].sae).toBe('');
  });

  test('수리에서 대상 반응명(term)이 바뀌면 기존 sae를 이식하지 않는다', async () => {
    const { output, finalCase } = await runStepARepairScenario({
      initialAdrRows: [baseAdr({ term: '전신 발진', sae: '중대 (입원/연장)' })],
      repairedAdrRows: [baseAdr({
        term: '두드러기',
        sae: '',
        evidenceSpans: [{ spanId: LATER_SPAN.spanId, quote: '두드러기 병변 관찰됨.' }],
      })],
    });
    expect(output.rows.adrRows[0].sae).toBe('');
    expect(finalCase?.adrRows[0].sae).toBe('');
  });

  test('수리에서 발현일·종료일·시각이 바뀌면 기존 sae를 이식하지 않는다', async () => {
    const { output: changedDate } = await runStepARepairScenario({
      initialAdrRows: [baseAdr({ startDate: '2026-03-03', sae: '중대 (입원/연장)' })],
      repairedAdrRows: [baseAdr({ startDate: '2026-03-05', sae: '' })],
    });
    expect(changedDate.rows.adrRows[0].sae).toBe('');

    const { output: changedTime } = await runStepARepairScenario({
      initialAdrRows: [baseAdr({ timeNote: '10:00', sae: '중대 (입원/연장)' })],
      repairedAdrRows: [baseAdr({ timeNote: '14:00', sae: '' })],
    });
    expect(changedTime.rows.adrRows[0].sae).toBe('');
  });

  test('수리에서 evidenceSpans가 바뀌면 기존 sae를 이식하지 않는다', async () => {
    const { output } = await runStepARepairScenario({
      initialAdrRows: [baseAdr({ sae: '중대 (입원/연장)' })],
      repairedAdrRows: [baseAdr({
        sae: '',
        evidenceSpans: [{ spanId: LATER_SPAN.spanId, quote: '전신 발진 추가 호전 보임.' }],
      })],
    });
    expect(output.rows.adrRows[0].sae).toBe('');
  });

  test('중복 term 행이나 수리에서 새로 생긴 행에는 기존 sae를 이식하지 않는다', async () => {
    const dupLater = baseAdr({
      startDate: '2026-03-05',
      sae: '',
      evidenceSpans: [{ spanId: LATER_SPAN.spanId, quote: '전신 발진 추가 호전 보임.' }],
    });
    const { output: duplicate } = await runStepARepairScenario({
      initialAdrRows: [baseAdr({ sae: '중대 (입원/연장)' }), dupLater],
      repairedAdrRows: [baseAdr({ sae: '' }), dupLater],
    });
    expect(duplicate.rows.adrRows.map((row) => row.sae)).toEqual(['', '']);

    const addedRow = {
      term: '두드러기',
      startDate: '2026-03-05',
      endDate: '',
      timeNote: '',
      outcome: '회복중',
      sae: '',
      action: '',
      evidenceSpans: [{ spanId: LATER_SPAN.spanId, quote: '두드러기 병변 관찰됨.' }],
    };
    const { output: withNew } = await runStepARepairScenario({
      initialAdrRows: [baseAdr({ sae: '중대 (입원/연장)' })],
      repairedAdrRows: [baseAdr({ sae: '' }), addedRow],
    });
    expect(withNew.rows.adrRows[0].sae).toBe('중대 (입원/연장)');
    expect(withNew.rows.adrRows[1].sae).toBe('');
  });

  test('clearedCells에 해당 반응의 sae 삭제 지시가 있으면 기존 sae를 이식하지 않는다', async () => {
    const { output, finalCase } = await runStepARepairScenario({
      initialAdrRows: [baseAdr({ sae: '중대 (입원/연장)' })],
      repairedAdrRows: [baseAdr({ sae: '' })],
      repairedClearedCells: [{ table: 'adrRows', row: '전신 발진', field: 'sae' }],
      reviewInstruction: '전신 발진 중대성 칸은 비워 주세요.',
    });
    expect(output.rows.adrRows[0].sae).toBe('');
    expect(finalCase?.adrRows[0].sae).toBe('');
  });

  test('수리에서 회복 결과(outcome)나 처치(action)가 바뀌면 기존 중대성을 이식하지 않는다', async () => {
    const { output: outcomeChanged, finalCase: outcomeFinal } = await runStepARepairScenario({
      initialAdrRows: [baseAdr({ outcome: '회복됨', sae: '비중대' })],
      repairedAdrRows: [baseAdr({ outcome: '치명적(사망)', sae: '' })],
    });
    expect(outcomeChanged.rows.adrRows[0].sae).toBe('');
    expect(outcomeFinal?.adrRows[0].sae).toBe('');

    const { output: actionChanged, finalCase: actionFinal } = await runStepARepairScenario({
      initialAdrRows: [baseAdr({ action: '', sae: '비중대' })],
      repairedAdrRows: [baseAdr({ action: '입원 치료', sae: '' })],
    });
    expect(actionChanged.rows.adrRows[0].sae).toBe('');
    expect(actionFinal?.adrRows[0].sae).toBe('');
  });

  test('수리 JSON의 sae가 비문자열(false·null)로 명시된 경우 fillRow 공란 변환 뒤 기존 값을 이식하지 않는다', async () => {
    const { output: boolSae, finalCase: boolFinal } = await runStepARepairScenario({
      initialAdrRows: [baseAdr({ sae: '중대 (입원/연장)' })],
      repairedAdrRows: [baseAdr({ sae: false })],
    });
    expect(boolSae.rows.adrRows[0].sae).toBe('');
    expect(boolFinal?.adrRows[0].sae).toBe('');

    const { output: nullSae, finalCase: nullFinal } = await runStepARepairScenario({
      initialAdrRows: [baseAdr({ sae: '중대 (입원/연장)' })],
      repairedAdrRows: [baseAdr({ sae: null })],
    });
    expect(nullSae.rows.adrRows[0].sae).toBe('');
    expect(nullFinal?.adrRows[0].sae).toBe('');
  });

  test('중대성 자체가 수정 대상이거나 구조화 field 없는 행 오류·불완전 근거·종료일/종료시각 변경 시 이식하지 않는다', () => {
    const prev: AdrRow = {
      term: '전신 발진',
      meddra: '',
      startDate: '2026-03-03',
      endDate: '2026-03-05',
      endTime: '12:00',
      timeNote: '09:00',
      outcome: '회복됨',
      sae: '중대 (입원/연장)',
      action: '',
      evidenceSpans: [{ spanId: ADR_SPAN.spanId, quote: '전신 발진 발생하여 입원 치료를 시행함.' }],
    };
    const blanked: AdrRow = { ...prev, sae: '' };

    const saeFieldError: VerificationViolation[] = [{
      code: 'V3',
      severity: 'error',
      message: '이상반응 전신 발진.sae 확인 필요',
      rowKey: '전신 발진',
      details: { kind: 'adr', rowKey: '전신 발진', field: 'sae', reason: 'numeric' },
    }];
    expect(preserveStepARepairSae([prev], [blanked], saeFieldError)[0].sae).toBe('');

    const unstructuredAdrRowError: VerificationViolation[] = [{
      code: 'V1',
      severity: 'error',
      message: '이상반응 행 근거 확인 필요',
      rowKey: '전신 발진',
    }];
    expect(preserveStepARepairSae([prev], [blanked], unstructuredAdrRowError)[0].sae).toBe('');

    const unrelatedSuspectError: VerificationViolation[] = [{
      code: 'V3',
      severity: 'error',
      message: '의심약 합성약 A.dose 용량 오류',
      rowKey: '합성약 A',
      details: { kind: 'suspect', rowKey: '합성약 A', field: 'dose', reason: 'dosage' },
    }];
    expect(preserveStepARepairSae([prev], [blanked], unrelatedSuspectError)[0].sae).toBe('중대 (입원/연장)');

    const noSpansPrev: AdrRow = { ...prev, evidenceSpans: [] };
    const noSpansNext: AdrRow = { ...blanked, evidenceSpans: [] };
    expect(preserveStepARepairSae([noSpansPrev], [noSpansNext], unrelatedSuspectError)[0].sae).toBe('');

    const quoteMissingPrev: AdrRow = { ...prev, evidenceSpans: [{ spanId: ADR_SPAN.spanId, quote: '' }] };
    const quoteMissingNext: AdrRow = { ...blanked, evidenceSpans: [{ spanId: ADR_SPAN.spanId, quote: '' }] };
    expect(preserveStepARepairSae([quoteMissingPrev], [quoteMissingNext], unrelatedSuspectError)[0].sae).toBe('');

    expect(preserveStepARepairSae([prev], [{ ...blanked, endDate: '2026-03-06' }], unrelatedSuspectError)[0].sae).toBe('');
    expect(preserveStepARepairSae([prev], [{ ...blanked, endTime: '15:00' }], unrelatedSuspectError)[0].sae).toBe('');
  });
});
