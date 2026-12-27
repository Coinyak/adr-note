import { describe, expect, test } from 'vitest';
import { DEFAULT_REPORT_CONFIG } from '../data/seedCases';
import { indexEmrLocal } from '../domain/emrIndex/index';
import type { VerificationViolation } from '../domain/verification/types';
import { runLongEmrPipeline } from '../workspace/ai/longEmrPipeline';
import type { StepAExtraction } from '../workspace/ai/longEmrPipelineSupport';
import { mergeStepARepairPatch } from '../workspace/ai/stepARepairMerge';
import { MAX_REPAIR_VIOLATIONS } from '../workspace/ai/targetedRepair';

const RAW = [
  '2026-11-01 합성약 A 50mg 투여 시작.',
  '2026-11-02 병용약 B 10mg 유지.',
  '2026-11-03 발진 발생. 중단 후 호전.',
].join('\n\n');
const DOC = indexEmrLocal(RAW, 'case_step_a_merge', { referenceDate: '2026-12-01' });

function baseExtraction(): StepAExtraction {
  return {
    patient: { name: '[PATIENT_1]', sexAge: 'F/50' },
    adrRows: [{
      term: '발진', meddra: '', startDate: '2026-11-03', endDate: '', timeNote: '',
      outcome: '회복됨', sae: '비중대', action: '항히스타민제',
      evidenceSpans: [{ spanId: DOC.spans[2].spanId, quote: '발진 발생' }],
    }],
    suspectRows: [{
      drug: '합성약 A', kpicQuery: '합성약 A', dose: '1', doseNote: '999mg', freq: '1', interval: '1',
      startDate: '2026-11-01', endDate: '2026-11-03', indication: '통증', meddraCode: '',
      action: '투여중지', rechallenge: '재투여하지 않음', lot: '',
      evidenceSpans: [{ spanId: DOC.spans[0].spanId, quote: '합성약 A 50mg 투여 시작' }],
    }],
    concomRows: [{
      drug: '병용약 B', kpicQuery: '병용약 B', dose: '1', doseNote: '10mg', freq: '1', interval: '1',
      startDate: '2026-11-02', endDate: '', indication: '고혈압', meddraCode: '',
      action: '용량변경없음', note: '',
      evidenceSpans: [{ spanId: DOC.spans[1].spanId, quote: '병용약 B 10mg 유지' }],
    }],
    pairEvals: [{ term: '발진', drug: '합성약 A' }],
    clinicalReasoning: { onset: '투여 2일 후 발진' },
    questions: [],
  };
}

const doseViolation: VerificationViolation = {
  code: 'V3',
  severity: 'error',
  message: '합성약 A doseNote 999mg 오류',
  rowKey: '합성약 A',
  details: { kind: 'suspect', rowIndex: 0, rowKey: '합성약 A', field: 'doseNote', value: '999mg', reason: 'dosage' },
};

describe('P0-1 Step A 국소 수리 부분 반영(_rowId 1:1 패치)', () => {
  test('빈 객체({})·미인식 키·무관 표 변경·MAX_REPAIR_VIOLATIONS 초과 대상은 거절한다', () => {
    const initial = baseExtraction();
    expect(mergeStepARepairPatch({ initialRows: initial, rawParsed: {}, violations: [doseViolation], spans: DOC.spans })).toBeNull();
    expect(mergeStepARepairPatch({ initialRows: initial, rawParsed: { unrelated: 1 }, violations: [doseViolation], spans: DOC.spans })).toBeNull();
    expect(mergeStepARepairPatch({
      initialRows: initial,
      rawParsed: { adrRows: [{ _rowId: 'adr_0', term: '발진', sae: '' }], concomRows: [] },
      violations: [doseViolation],
      spans: DOC.spans,
    })).toBeNull();

    const manyViolations: VerificationViolation[] = [
      ...Array.from({ length: MAX_REPAIR_VIOLATIONS }, (_, idx) => ({
        code: 'V3' as const, severity: 'error' as const, message: `other ${idx}`,
        details: { kind: 'concom', rowIndex: idx, rowKey: `기타약 ${idx}`, field: 'doseNote', value: '1mg', reason: 'dosage' },
      })),
      doseViolation,
    ];
    expect(mergeStepARepairPatch({
      initialRows: initial,
      rawParsed: { suspectRows: [{ _rowId: 'sus_0', doseNote: '50mg' }] },
      violations: manyViolations,
      spans: DOC.spans,
    })).toBeNull();
  });

  test('용량 한 칸만 부분 응답해도 병용약·이상반응·다른 셀·중대성을 유지한다', () => {
    const initial = baseExtraction();
    const merged = mergeStepARepairPatch({
      initialRows: initial,
      rawParsed: {
        suspectRows: [{ _rowId: 'sus_0', drug: '합성약 A', doseNote: '50mg', action: '용량변경없음', endDate: '' }],
      },
      violations: [doseViolation],
      spans: DOC.spans,
    });
    expect(merged).not.toBeNull();
    expect(merged!.suspectRows[0]).toMatchObject({
      drug: '합성약 A',
      doseNote: '50mg',
      action: '투여중지',
      endDate: '2026-11-03',
      rechallenge: '재투여하지 않음',
    });
    expect((merged!.suspectRows[0] as unknown as Record<string, unknown>)._rowId).toBeUndefined();
    expect(merged!.adrRows).toEqual(initial.adrRows);
    expect(merged!.concomRows).toEqual(initial.concomRows);
    expect(merged!.patient).toEqual(initial.patient);
    expect(merged!.pairEvals).toEqual(initial.pairEvals);
  });

  test('누락·빈 배열([])은 삭제하지 않으며, V1 대상 행의 명시적 delete:true만 삭제하고 pairEvals를 동기화한다', () => {
    const initial = baseExtraction();
    const v1Adr: VerificationViolation = {
      code: 'V1', severity: 'error', message: '미존재 스팬', rowKey: '발진', spanId: DOC.spans[2].spanId,
    };
    expect(mergeStepARepairPatch({
      initialRows: initial,
      rawParsed: { adrRows: [] },
      violations: [v1Adr],
      spans: DOC.spans,
    })).toBeNull();

    // 비V1 행의 delete:true 무시
    expect(mergeStepARepairPatch({
      initialRows: initial,
      rawParsed: { suspectRows: [{ _rowId: 'sus_0', delete: true }] },
      violations: [doseViolation],
      spans: DOC.spans,
    })).toBeNull();

    // V1 행이 부분 응답에서 생략되면 삭제되지 않음(다른 행만 수정 시 보호)
    const omitV1 = mergeStepARepairPatch({
      initialRows: initial,
      rawParsed: { suspectRows: [{ _rowId: 'sus_0', doseNote: '50mg' }] },
      violations: [v1Adr, doseViolation],
      spans: DOC.spans,
    });
    expect(omitV1?.adrRows).toHaveLength(1);
    expect(omitV1?.suspectRows[0].doseNote).toBe('50mg');

    // V1 행에 delete:true가 명시된 경우에만 삭제되고 pairEvals도 정리됨
    const explicitDelete = mergeStepARepairPatch({
      initialRows: initial,
      rawParsed: { adrRows: [{ _rowId: 'adr_0', delete: true }] },
      violations: [v1Adr],
      spans: DOC.spans,
    });
    expect(explicitDelete?.adrRows).toEqual([]);
    expect(explicitDelete?.pairEvals).toEqual([]);

    // 미투약 약 복구 삽입 차단
    const resurrect = mergeStepARepairPatch({
      initialRows: { ...initial, concomRows: [] },
      rawParsed: {
        suspectRows: [{ _rowId: 'sus_0', doseNote: '50mg' }],
        concomRows: [{ drug: '미투약약 Z', doseNote: '5mg' }],
      },
      violations: [doseViolation],
      spans: DOC.spans,
    });
    expect(resurrect?.concomRows).toEqual([]);
  });

  test('다중행·순서 변경은 _rowId로 1:1 패치하고, _rowId 없는 중복 행은 거절한다', () => {
    const twoRounds: StepAExtraction = {
      ...baseExtraction(),
      suspectRows: [
        { ...baseExtraction().suspectRows[0], startDate: '2026-05-01', doseNote: '999mg' },
        { ...baseExtraction().suspectRows[0], startDate: '2026-06-15', doseNote: '25mg' },
      ],
    };
    const byId = mergeStepARepairPatch({
      initialRows: twoRounds,
      rawParsed: {
        suspectRows: [
          { _rowId: 'sus_1', doseNote: '25mg' },
          { _rowId: 'sus_0', doseNote: '50mg' },
        ],
      },
      violations: [doseViolation],
      spans: DOC.spans,
    });
    expect(byId?.suspectRows.map((row) => [row.startDate, row.doseNote])).toEqual([
      ['2026-05-01', '50mg'],
      ['2026-06-15', '25mg'],
    ]);

    const ambiguous = mergeStepARepairPatch({
      initialRows: twoRounds,
      rawParsed: { suspectRows: [{ drug: '합성약 A', doseNote: '50mg' }] },
      violations: [doseViolation],
      spans: DOC.spans,
    });
    expect(ambiguous).toBeNull();

    // rowIndex: 0 위반은 동명 복수 회차 중 sus_1의 수정·삭제를 열지 않는다.
    const targetedZeroOnly = mergeStepARepairPatch({
      initialRows: twoRounds,
      rawParsed: { suspectRows: [{ _rowId: 'sus_1', doseNote: '999mg' }] },
      violations: [doseViolation],
      spans: DOC.spans,
    });
    expect(targetedZeroOnly).toBeNull();

    const v1ZeroOnly: VerificationViolation = {
      code: 'V1', severity: 'error', message: '1회차 스팬 오류', rowKey: '합성약 A',
      details: { kind: 'suspect', rowIndex: 0, rowKey: '합성약 A' },
    };
    expect(mergeStepARepairPatch({
      initialRows: twoRounds,
      rawParsed: { suspectRows: [{ _rowId: 'sus_1', delete: true }] },
      violations: [v1ZeroOnly],
      spans: DOC.spans,
    })).toBeNull();
  });

  test('runLongEmrPipeline: 수리 프롬프트에 _rowId가 들어가고 {} 응답에서도 표가 유지된다', async () => {
    const initial = baseExtraction();
    let seenRepairPrompt = '';
    const out = await runLongEmrPipeline({
      rawEmr: RAW,
      caseId: 'case_empty_repair',
      reportConfig: DEFAULT_REPORT_CONFIG,
      doc: DOC,
      skipLiterature: true,
      enableChunkMap: false,
      callAi: async (prompt, { stage }) => {
        if (stage === 'extract') return JSON.stringify(initial);
        if (stage === 'repair') {
          seenRepairPrompt = prompt;
          return '{}';
        }
        return JSON.stringify({
          opinion: '합성약 A 투여 후 발진이 발생하여 중단 후 회복되었다.',
          causality: { who: 'Possible (가능함)', pairs: [{ term: '발진', drug: '합성약 A', who: 'Possible (가능함)' }] },
        });
      },
    });
    expect(seenRepairPrompt).toContain('_rowId');
    expect(seenRepairPrompt).toContain('sus_0');
    expect(out.repairCalls).toBe(1);
    expect(out.rows.adrRows).toHaveLength(1);
    expect(out.rows.concomRows).toHaveLength(1);
    expect(out.rows.suspectRows).toHaveLength(1);
    expect(out.rows.suspectRows[0].doseNote).toBe('');
    expect(out.numericHold?.rows.some((row) => row.field === 'doseNote')).toBe(true);
  });

  test('runLongEmrPipeline: V1 대상 행의 명시적 delete:true 통합 삭제 및 대상 필드 변경을 반영한다', async () => {
    const initial: StepAExtraction = {
      ...baseExtraction(),
      adrRows: [{
        ...baseExtraction().adrRows[0],
        evidenceSpans: [{ spanId: 'S9999', quote: '없는 인용' }],
      }],
      suspectRows: [{ ...baseExtraction().suspectRows[0], doseNote: '50mg' }],
    };
    const deletedOut = await runLongEmrPipeline({
      rawEmr: RAW,
      caseId: 'case_explicit_delete_int',
      reportConfig: DEFAULT_REPORT_CONFIG,
      doc: DOC,
      skipLiterature: true,
      enableChunkMap: false,
      callAi: async (_prompt, { stage }) => {
        if (stage === 'extract') return JSON.stringify(initial);
        if (stage === 'repair') return JSON.stringify({ adrRows: [{ _rowId: 'adr_0', delete: true }] });
        return JSON.stringify({ opinion: '합성약 A 투여 기록 확인.', causality: { who: 'Unassessable', pairs: [] } });
      },
    });
    expect(deletedOut.rows.adrRows).toEqual([]);
    expect(deletedOut.rows.pairEvals).toEqual([]);
    expect(deletedOut.rows.suspectRows).toHaveLength(1);
    expect(deletedOut.rows.concomRows).toHaveLength(1);

    const saeTargetInitial: StepAExtraction = {
      ...baseExtraction(),
      adrRows: [{ ...baseExtraction().adrRows[0], sae: '중대 (입원하지 않음)' }],
      suspectRows: [{ ...baseExtraction().suspectRows[0], doseNote: '50mg' }],
    };
    const saeChangedOut = await runLongEmrPipeline({
      rawEmr: RAW,
      caseId: 'case_sae_target_int',
      reportConfig: DEFAULT_REPORT_CONFIG,
      doc: DOC,
      skipLiterature: true,
      enableChunkMap: false,
      callAi: async (_prompt, { stage }) => {
        if (stage === 'extract') return JSON.stringify(saeTargetInitial);
        if (stage === 'repair') return JSON.stringify({ adrRows: [{ _rowId: 'adr_0', sae: '비중대' }] });
        return JSON.stringify({
          opinion: '합성약 A 투여 후 발진이 발생하여 중단 후 회복되었다.',
          causality: { who: 'Possible (가능함)', pairs: [{ term: '발진', drug: '합성약 A', who: 'Possible (가능함)' }] },
        });
      },
    });
    // V3/sae 비오류 시 비표적 편집은 차단되며, 실제 대상 변경(sae 공란/수정)은 아래 V1/근거 변경으로 검증한다.
    expect(saeChangedOut.rows.adrRows[0].sae).toBe('중대 (입원하지 않음)');

    const v1FixedOut = await runLongEmrPipeline({
      rawEmr: RAW,
      caseId: 'case_v1_target_changed_int',
      reportConfig: DEFAULT_REPORT_CONFIG,
      doc: DOC,
      skipLiterature: true,
      enableChunkMap: false,
      callAi: async (_prompt, { stage }) => {
        if (stage === 'extract') return JSON.stringify(initial);
        if (stage === 'repair') {
          return JSON.stringify({
            adrRows: [{
              _rowId: 'adr_0',
              evidenceSpans: [{ spanId: DOC.spans[2].spanId, quote: '발진 발생' }],
            }],
          });
        }
        return JSON.stringify({
          opinion: '합성약 A 투여 후 발진이 발생하여 중단 후 회복되었다.',
          causality: { who: 'Possible (가능함)', pairs: [{ term: '발진', drug: '합성약 A', who: 'Possible (가능함)' }] },
        });
      },
    });
    expect(v1FixedOut.rows.adrRows).toHaveLength(1);
    expect(v1FixedOut.rows.adrRows[0].evidenceSpans?.[0].spanId).toBe(DOC.spans[2].spanId);
    expect(v1FixedOut.rows.adrRows[0].sae).toBe('비중대');
  });

  test('V3 용량 오류에서 동일 약·오류 용량을 직접 입증하는 근거 스팬만 중복 없이 추가하고 충돌·타약·무근거·doseNote→dose 변경은 거부한다', async () => {
    const spans = [
      { spanId: 'S0001', rawExcerpt: 'Alpha 투여 시작' },
      { spanId: 'S0002', rawExcerpt: 'Alpha 50mg' },
      { spanId: 'S0003', rawExcerpt: 'Beta 50mg' },
      { spanId: 'S0004', rawExcerpt: '2026-06-15 Alpha 50mg' },
      { spanId: 'S0005', rawExcerpt: 'Alpha 25mg' },
    ] as unknown as typeof DOC.spans;
    const rawText = spans.map((s) => s.rawExcerpt).join('\n\n');
    const makeInitial = (startDate = '', extraRounds = false): StepAExtraction => ({
      adrRows: [{
        term: '발진', meddra: '', startDate: '', endDate: '', timeNote: '',
        outcome: '회복됨', sae: '비중대', action: '',
        evidenceSpans: [{ spanId: 'S0001', quote: 'Alpha 투여 시작' }],
      }],
      suspectRows: [
        {
          drug: 'Alpha', kpicQuery: 'Alpha', dose: '', doseNote: '50mg', freq: '', interval: '',
          startDate, endDate: '', indication: '', meddraCode: '',
          action: '투여중지', rechallenge: '모름', lot: '',
          evidenceSpans: [{ spanId: 'S0001', quote: 'Alpha 투여 시작' }],
        },
        ...(extraRounds ? [{
          drug: 'Alpha', kpicQuery: 'Alpha', dose: '', doseNote: '50mg', freq: '', interval: '',
          startDate: '2026-06-15', endDate: '', indication: '', meddraCode: '',
          action: '투여중지', rechallenge: '모름', lot: '',
          evidenceSpans: [{ spanId: 'S0004', quote: '2026-06-15 Alpha 50mg' }],
        }] : []),
      ],
      concomRows: [{
        drug: 'Beta', kpicQuery: 'Beta', dose: '', doseNote: '50mg', freq: '', interval: '',
        startDate: '', endDate: '', indication: '', meddraCode: '',
        action: '용량변경없음', note: '',
        evidenceSpans: [{ spanId: 'S0003', quote: 'Beta 50mg' }],
      }],
      pairEvals: [{ term: '발진', drug: 'Alpha' }],
      clinicalReasoning: {},
      questions: [],
    });
    const v3DoseNote: VerificationViolation = {
      code: 'V3', severity: 'error', message: 'Alpha.doseNote 50mg 근거 부족', rowKey: 'Alpha',
      details: { kind: 'suspect', rowIndex: 0, rowKey: 'Alpha', field: 'doseNote', value: '50mg', reason: 'dosage' },
    };

    // 날짜 미기재 자체는 거부하지 않고 S0001 보존 + S0002 추가 (중복 S0001 재전달 시 중복 방지).
    const appended = mergeStepARepairPatch({
      initialRows: makeInitial(''),
      rawParsed: {
        suspectRows: [{
          _rowId: 'sus_0',
          evidenceSpans: [{ spanId: 'S0001', quote: 'Alpha 투여 시작' }, { spanId: 'S0002', quote: 'Alpha 50mg' }],
        }],
      },
      violations: [v3DoseNote],
      spans,
    });
    expect(appended).not.toBeNull();
    expect(appended!.suspectRows[0].evidenceSpans?.map((r) => r.spanId)).toEqual(['S0001', 'S0002']);
    expect(appended!.adrRows[0].sae).toBe('비중대');
    expect(appended!.concomRows).toEqual(makeInitial('').concomRows);

    // 타 약(Beta 50mg)·다른 용량(Alpha 25mg)·가짜 스팬·다른 회차 날짜 충돌(2026-06-15)은 거부한다.
    expect(mergeStepARepairPatch({
      initialRows: makeInitial(''),
      rawParsed: { suspectRows: [{ _rowId: 'sus_0', evidenceSpans: [{ spanId: 'S0003', quote: 'Beta 50mg' }] }] },
      violations: [v3DoseNote],
      spans,
    })).toBeNull();
    expect(mergeStepARepairPatch({
      initialRows: makeInitial(''),
      rawParsed: { suspectRows: [{ _rowId: 'sus_0', evidenceSpans: [{ spanId: 'S0005', quote: 'Alpha 25mg' }] }] },
      violations: [v3DoseNote],
      spans,
    })).toBeNull();
    expect(mergeStepARepairPatch({
      initialRows: makeInitial(''),
      rawParsed: { suspectRows: [{ _rowId: 'sus_0', evidenceSpans: [{ spanId: 'S9999', quote: 'Alpha 50mg' }] }] },
      violations: [v3DoseNote],
      spans,
    })).toBeNull();
    expect(mergeStepARepairPatch({
      initialRows: makeInitial('2026-05-01', true),
      rawParsed: { suspectRows: [{ _rowId: 'sus_0', evidenceSpans: [{ spanId: 'S0004', quote: '2026-06-15 Alpha 50mg' }] }] },
      violations: [v3DoseNote],
      spans,
    })).toBeNull();

    // doseNote -> dose 전면 허용 금지.
    expect(mergeStepARepairPatch({
      initialRows: makeInitial(''),
      rawParsed: { suspectRows: [{ _rowId: 'sus_0', dose: '50mg' }] },
      violations: [v3DoseNote],
      spans,
    })).toBeNull();

    // 실제 runLongEmrPipeline repair → 재검증 → 최종 표 통합 검증.
    const docLocal = {
      ...DOC,
      source: { ...DOC.source, rawText },
      spans,
      annotations: spans.map((s) => ({
        spanId: s.spanId,
        sourceId: DOC.source.sourceId,
        polarity: 'affirmed' as const,
        temporality: 'current' as const,
        experiencer: 'patient' as const,
        adminStatus: 'administered' as const,
        riskSignals: [],
        entities: [],
      })),
      curation: spans.map((s) => ({
        caseId: 'case_v3_span_append_int',
        spanId: s.spanId,
        sourceId: DOC.source.sourceId,
        pool: 'active' as const,
        reasonCode: 'SYNTH',
        reasonLabel: '합성',
        promotedBy: 'auto' as const,
        updatedAt: '2026-12-27T00:00:00.000Z',
      })),
    };
    const out = await runLongEmrPipeline({
      rawEmr: rawText,
      caseId: 'case_v3_span_append_int',
      reportConfig: DEFAULT_REPORT_CONFIG,
      doc: docLocal,
      spans,
      annotations: docLocal.annotations,
      skipLiterature: true,
      enableChunkMap: false,
      callAi: async (_prompt, { stage }) => {
        if (stage === 'extract') return JSON.stringify(makeInitial(''));
        if (stage === 'repair') {
          return JSON.stringify({
            suspectRows: [{ _rowId: 'sus_0', evidenceSpans: [{ spanId: 'S0002', quote: 'Alpha 50mg' }] }],
          });
        }
        return JSON.stringify({
          opinion: 'Alpha 50mg 투여 후 발진이 발생하여 중단 후 회복되었다.',
          causality: { who: 'Possible (가능함)', pairs: [{ term: '발진', drug: 'Alpha', who: 'Possible (가능함)' }] },
        });
      },
    });
    expect(out.repairCalls).toBe(1);
    expect(out.rows.suspectRows[0].doseNote).toBe('50mg');
    expect(out.rows.suspectRows[0].evidenceSpans?.map((r) => r.spanId)).toEqual(['S0001', 'S0002']);
    expect(out.violations.filter((v) => v.code === 'V3' && v.severity === 'error')).toEqual([]);
  });

  test('5대 안전성 반례(표에 Beta 없음) 전부 거부 + V1 인용 교정 시 비표적 sae·outcome 보존 및 신규 행 삽입 차단', async () => {
    const makeDoc = (s2Text: string) => {
      const spans = [
        { spanId: 'S0001', rawExcerpt: '2026-01-02 Alpha 투여 시작' },
        { spanId: 'S0002', rawExcerpt: s2Text },
      ] as unknown as typeof DOC.spans;
      return {
        rawText: spans.map((s) => s.rawExcerpt).join('\n\n'),
        spans,
        doc: {
          ...DOC,
          source: { ...DOC.source, rawText: spans.map((s) => s.rawExcerpt).join('\n\n') },
          spans,
          annotations: spans.map((s) => ({
            spanId: s.spanId, sourceId: DOC.source.sourceId,
            polarity: 'affirmed' as const, temporality: 'current' as const, experiencer: 'patient' as const,
            adminStatus: 'administered' as const, riskSignals: [], entities: [],
          })),
          curation: spans.map((s) => ({
            caseId: 'case_codex_5', spanId: s.spanId, sourceId: DOC.source.sourceId,
            pool: 'active' as const, reasonCode: 'SYNTH', reasonLabel: '합성',
            promotedBy: 'auto' as const, updatedAt: '2026-12-27T00:00:00.000Z',
          })),
        },
      };
    };
    const initialExtract = {
      adrRows: [{
        term: '발진', meddra: '', startDate: '2026-01-02', endDate: '', timeNote: '',
        outcome: '회복됨', sae: '비중대', action: '',
        evidenceSpans: [{ spanId: 'S0001', quote: '2026-01-02 Alpha 투여 시작' }],
      }],
      suspectRows: [{
        drug: 'Alpha', kpicQuery: 'Alpha', dose: '', doseNote: '50mg', freq: '', interval: '',
        startDate: '2026-01-02', endDate: '', indication: '', meddraCode: '',
        action: '투여중지', rechallenge: '모름', lot: '',
        evidenceSpans: [{ spanId: 'S0001', quote: '2026-01-02 Alpha 투여 시작' }],
      }],
      concomRows: [],
      pairEvals: [{ term: '발진', drug: 'Alpha' }],
    };
    const badCases: Array<[string, string]> = [
      ['Beta 50mg', 'Beta 50mg'],
      ['50mg', '50mg'],
      ['Alpha 50mg, Beta 25mg', 'Beta 25mg'],
      ['2025.01.01 Alpha 50mg', 'Alpha 50mg'],
      ['2025-01-01 Alpha 50mg\n2026-01-02 Alpha 25mg', '2025-01-01 Alpha 50mg'],
    ];
    for (const [s2Text, quote] of badCases) {
      const { rawText, spans, doc } = makeDoc(s2Text);
      const out = await runLongEmrPipeline({
        rawEmr: rawText, caseId: 'case_codex_5', reportConfig: DEFAULT_REPORT_CONFIG,
        doc, spans, annotations: doc.annotations, skipLiterature: true, enableChunkMap: false,
        callAi: async (_prompt, { stage }) => {
          if (stage === 'extract') return JSON.stringify(initialExtract);
          if (stage === 'repair') return JSON.stringify({ suspectRows: [{ _rowId: 'sus_0', evidenceSpans: [{ spanId: 'S0002', quote }] }] });
          return JSON.stringify({ opinion: 'Alpha 투여 확인.' });
        },
      });
      expect(out.rows.suspectRows[0].evidenceSpans?.map((r) => r.spanId), s2Text).toEqual(['S0001']);
      expect(out.rows.suspectRows[0].doseNote, s2Text).toBe('');
      expect(out.violations.some((v) => v.code === 'V3' && v.severity === 'error'), s2Text).toBe(true);
    }

    // V1 인용 교정 시 같은 행의 비표적 sae·outcome 덮어쓰기와 신규 Beta 행 삽입을 차단한다.
    const { rawText, spans, doc } = makeDoc('Alpha 50mg');
    const v1Adr: VerificationViolation = {
      code: 'V1', severity: 'error', message: '발진 인용 오류', rowKey: '발진',
      details: { kind: 'adr', rowIndex: 0, rowKey: '발진' },
    };
    const mergedV1 = mergeStepARepairPatch({
      initialRows: initialExtract,
      rawParsed: {
        adrRows: [{
          _rowId: 'adr_0', term: '발진', sae: '중대 (입원/연장)', outcome: '미회복',
          evidenceSpans: [{ spanId: 'S0001', quote: '2026-01-02 Alpha 투여 시작' }],
        }],
        suspectRows: [
          { _rowId: 'sus_0', drug: 'Alpha' },
          { drug: 'Beta', doseNote: '25mg', evidenceSpans: [{ spanId: 'S0002', quote: 'Alpha 50mg' }] },
        ],
      },
      violations: [v1Adr],
      spans,
    });
    expect(mergedV1).toBeNull();
    const mergedV1WithSpan = mergeStepARepairPatch({
      initialRows: {
        ...initialExtract,
        adrRows: [{ ...initialExtract.adrRows[0], evidenceSpans: [{ spanId: 'S9999', quote: '없음' }] }],
      },
      rawParsed: {
        adrRows: [{
          _rowId: 'adr_0', term: '발진', sae: '중대 (입원/연장)', outcome: '미회복',
          evidenceSpans: [{ spanId: 'S0001', quote: '2026-01-02 Alpha 투여 시작' }],
        }],
        suspectRows: [{ drug: 'Beta', evidenceSpans: [{ spanId: 'S0002', quote: 'Alpha 50mg' }] }],
      },
      violations: [v1Adr],
      spans,
    });
    expect(mergedV1WithSpan?.adrRows[0]).toMatchObject({ term: '발진', sae: '비중대', outcome: '회복됨' });
    expect(mergedV1WithSpan?.adrRows[0].evidenceSpans?.[0].spanId).toBe('S0001');
    expect(mergedV1WithSpan?.suspectRows.map((r) => r.drug)).toEqual(['Alpha']);
    expect(rawText.length).toBeGreaterThan(0);
    expect(doc.spans).toHaveLength(2);
  });
});
