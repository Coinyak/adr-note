import { describe, expect, test } from 'vitest';
import { createBlankCase, DEFAULT_REPORT_CONFIG } from '../data/seedCases';
import { indexEmrLocal } from '../domain/emrIndex/index';
import { runLongEmrPipeline } from '../workspace/ai/longEmrPipeline';
import { mergeStepARepairPatch } from '../workspace/ai/stepARepairMerge';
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
    meddra: '',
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
    kpicQuery: '',
    dose,
    doseNote: '',
    freq: '',
    interval: '',
    startDate: '2026-03-01',
    endDate: '2026-03-03',
    indication: '',
    meddraCode: '',
    action: '투여중지',
    rechallenge: '재투여하지 않음',
    lot: '',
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

  // P0-1 계약 전환: Step A 수리는 비표적 adrRows의 임의 변경(다른 유효값, 무효값, 반응명/날짜/근거/결과/처치 변경,
  // 중복·신규 행, 비표적 clearedCells, 비문자열 sae)을 무시하고 최초 adrRows를 보존한다.
  // 대상이 실제로 바뀐 경우 중대성을 오이식하지 않는 불변식은 아래 runLongEmrPipeline·mergeStepARepairPatch 경로 테스트로 검증한다.
  test('비표적 adrRows 변경 시도는 모두 무시하고 최초 유효/무효 상태를 그대로 유지한다', async () => {
    const unchanged = await runStepARepairScenario({
      initialAdrRows: [baseAdr({ sae: '중대 (입원/연장)' })],
      repairedAdrRows: [baseAdr({ sae: '비중대' })],
    });
    expect(unchanged.output.rows.adrRows[0].sae).toBe('중대 (입원/연장)');

    const invalidIgnored = await runStepARepairScenario({
      initialAdrRows: [baseAdr({ sae: '중대 (입원/연장)' })],
      repairedAdrRows: [baseAdr({ sae: '판단 보류' })],
    });
    expect(invalidIgnored.output.rows.adrRows[0].sae).toBe('중대 (입원/연장)');

    const initialInvalidKept = await runStepARepairScenario({
      initialAdrRows: [baseAdr({ sae: '중대 (입원하지 않음)' })],
      repairedAdrRows: [baseAdr({ sae: '' })],
    });
    expect(initialInvalidKept.output.rows.adrRows[0].sae).toBe('중대 (입원하지 않음)');

    const termIgnored = await runStepARepairScenario({
      initialAdrRows: [baseAdr({ term: '전신 발진', sae: '중대 (입원/연장)' })],
      repairedAdrRows: [baseAdr({
        term: '두드러기',
        sae: '',
        evidenceSpans: [{ spanId: LATER_SPAN.spanId, quote: '두드러기 병변 관찰됨.' }],
      })],
    });
    expect(termIgnored.output.rows.adrRows[0]).toMatchObject({ term: '전신 발진', sae: '중대 (입원/연장)' });

    const dateTimeIgnored = await runStepARepairScenario({
      initialAdrRows: [baseAdr({ startDate: '2026-03-03', timeNote: '10:00', sae: '중대 (입원/연장)' })],
      repairedAdrRows: [baseAdr({ startDate: '2026-03-05', timeNote: '14:00', sae: '' })],
    });
    expect(dateTimeIgnored.output.rows.adrRows[0]).toMatchObject({ startDate: '2026-03-03', timeNote: '10:00', sae: '중대 (입원/연장)' });

    const spanIgnored = await runStepARepairScenario({
      initialAdrRows: [baseAdr({ sae: '중대 (입원/연장)' })],
      repairedAdrRows: [baseAdr({
        sae: '',
        evidenceSpans: [{ spanId: LATER_SPAN.spanId, quote: '전신 발진 추가 호전 보임.' }],
      })],
    });
    expect(spanIgnored.output.rows.adrRows[0].evidenceSpans?.[0].spanId).toBe(ADR_SPAN.spanId);

    const dupLater = baseAdr({
      startDate: '2026-03-05',
      sae: '',
      evidenceSpans: [{ spanId: LATER_SPAN.spanId, quote: '전신 발진 추가 호전 보임.' }],
    });
    const dupIgnored = await runStepARepairScenario({
      initialAdrRows: [baseAdr({ sae: '중대 (입원/연장)' }), dupLater],
      repairedAdrRows: [baseAdr({ sae: '' }), dupLater],
    });
    expect(dupIgnored.output.rows.adrRows.map((row) => row.sae)).toEqual(['중대 (입원/연장)', '']);

    const clearedIgnored = await runStepARepairScenario({
      initialAdrRows: [baseAdr({ sae: '중대 (입원/연장)' })],
      repairedAdrRows: [baseAdr({ sae: '' })],
      repairedClearedCells: [{ table: 'adrRows', row: '전신 발진', field: 'sae' }],
      reviewInstruction: '전신 발진 중대성 칸은 비워 주세요.',
    });
    expect(clearedIgnored.output.rows.adrRows[0].sae).toBe('중대 (입원/연장)');

    const outcomeActionIgnored = await runStepARepairScenario({
      initialAdrRows: [baseAdr({ outcome: '회복됨', action: '', sae: '비중대' })],
      repairedAdrRows: [baseAdr({ outcome: '치명적(사망)', action: '입원 치료', sae: '' })],
    });
    expect(outcomeActionIgnored.output.rows.adrRows[0]).toMatchObject({ outcome: '회복됨', action: '', sae: '비중대' });

    const nonStringIgnored = await runStepARepairScenario({
      initialAdrRows: [baseAdr({ sae: '중대 (입원/연장)' })],
      repairedAdrRows: [baseAdr({ sae: false })],
    });
    expect(nonStringIgnored.output.rows.adrRows[0].sae).toBe('중대 (입원/연장)');
  });

  test('실제 Step A 수리 경로에서 표적·비표적 행, 중복 반응, wholeRow 수리, 수동 잠금 호환을 검증한다', async () => {
    const baseSuspect = suspectRow('50mg');
    const prevAdr = baseAdr({
      endDate: '2026-03-05',
      endTime: '12:00',
      timeNote: '09:00',
      outcome: '회복됨',
      sae: '중대 (입원/연장)',
    });
    const wholeRowAdrError: VerificationViolation = {
      code: 'V3',
      severity: 'error',
      message: '이상반응 행 전체 확인 필요',
      rowKey: '전신 발진',
      details: { kind: 'adr', rowIndex: 0, rowKey: '전신 발진' },
    };
    const blankBlocked = mergeStepARepairPatch({
      initialRows: { adrRows: [prevAdr], suspectRows: [baseSuspect], concomRows: [] },
      rawParsed: { adrRows: [{ _rowId: 'adr_0', sae: '' }] },
      violations: [wholeRowAdrError],
      spans: DOC.spans,
    });
    expect(blankBlocked).toBeNull();

    const changedAllowed = mergeStepARepairPatch({
      initialRows: { adrRows: [prevAdr], suspectRows: [baseSuspect], concomRows: [] },
      rawParsed: { adrRows: [{ _rowId: 'adr_0', sae: '비중대' }] },
      violations: [wholeRowAdrError],
      spans: DOC.spans,
    });
    expect(changedAllowed?.adrRows[0].sae).toBe('비중대');

    // 표적 sae 필드 오류는 실제 빈값 변경을 허용하되, 비표적·구조화 field 없는 V1 인용 오류는 sae를 보호한다.
    const saeFieldError: VerificationViolation = {
      code: 'V3',
      severity: 'error',
      message: '이상반응 전신 발진.sae 확인 필요',
      rowKey: '전신 발진',
      details: { kind: 'adr', rowIndex: 0, rowKey: '전신 발진', field: 'sae', reason: 'numeric' },
    };
    const saeCleared = mergeStepARepairPatch({
      initialRows: { adrRows: [prevAdr], suspectRows: [baseSuspect], concomRows: [] },
      rawParsed: { adrRows: [{ _rowId: 'adr_0', sae: '' }] },
      violations: [saeFieldError],
      spans: DOC.spans,
    });
    expect(saeCleared?.adrRows[0].sae).toBe('');

    const v1AdrOnly: VerificationViolation = {
      code: 'V1',
      severity: 'error',
      message: '이상반응 행 근거 확인 필요',
      rowKey: '전신 발진',
      details: { kind: 'adr', rowIndex: 0, rowKey: '전신 발진' },
    };
    expect(mergeStepARepairPatch({
      initialRows: { adrRows: [prevAdr], suspectRows: [baseSuspect], concomRows: [] },
      rawParsed: { adrRows: [{ _rowId: 'adr_0', sae: '', endDate: '2026-03-06', endTime: '15:00' }] },
      violations: [v1AdrOnly],
      spans: DOC.spans,
    })).toBeNull();

    // 불완전 근거·종료일/시각이 다른 형제 중복 행에 중대성을 오이식하지 않는다.
    const siblingNoSpan = baseAdr({ startDate: '2026-03-05', sae: '', evidenceSpans: [] });
    const dupPreserved = await runStepARepairScenario({
      initialAdrRows: [prevAdr, siblingNoSpan],
      repairedAdrRows: [{ ...prevAdr, sae: '' }, { ...siblingNoSpan, sae: '' }],
    });
    expect(dupPreserved.output.rows.adrRows.map((row) => row.sae)).toEqual(['중대 (입원/연장)', '']);
  });

  test('수동 잠금된 WHO/한국형 항목은 무관한 Step A 수리 후 적용 경로에서도 보존된다', async () => {
    const lockedKor = [
      { label: '1. 시간적 선후관계', state: 'ok' as const, score: 3, note: '수동 잠금', locked: true },
    ];
    const { parsed } = await runStepARepairScenario({
      initialAdrRows: [baseAdr({ sae: '중대 (입원/연장)' })],
      repairedAdrRows: [baseAdr({ sae: '' })],
    });
    expect(parsed?.ok).toBe(true);
    const working = {
      ...createBlankCase(),
      id: 'case_repair_sae_lock',
      isBlank: false,
      detail: RAW_EMR,
      rawEmr: RAW_EMR,
      evalSummary: {
        ...createBlankCase().evalSummary,
        korItems: lockedKor,
        pairEvals: [{
          id: 'p_lock', term: '전신 발진', drug: '합성약 A', who: 'Possible (가능함)', whoLocked: true,
          kor: '3점 (Possible)', naranjo: '0점 (Doubtful)', ctcae: '미평가', sae: '중대 (입원/연장)', outcome: '회복중',
          korItems: lockedKor,
        }],
      },
    };
    const applied = parsed ? applyParsedReview({
      working, parsed, sourceDetail: RAW_EMR, sourceRawEmr: RAW_EMR, reportProgress: () => undefined,
    }) : null;
    expect(applied?.working.adrRows[0].sae).toBe('중대 (입원/연장)');
    expect(applied?.working.evalSummary.pairEvals?.[0]).toMatchObject({ who: 'Possible (가능함)', whoLocked: true });
    expect(applied?.working.evalSummary.pairEvals?.[0].korItems?.[0]).toMatchObject({ score: 3, locked: true });
  });
});
