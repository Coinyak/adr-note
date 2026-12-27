import { describe, expect, test } from 'vitest';
import { computeDrugAndCellMetrics, summarizeCellMetrics } from '../../evals/no-harm/metrics';
import { scoreTables, type NoHarmChart } from '../../evals/no-harm/score';
import { createBlankCase } from '../data/seedCases';
import { applyStructuredProposal } from '../domain/adrUpdate';
import { keepTableValues } from '../domain/verification/previousRows';
import { ignoreUnrequestedClears, DEFAULT_REVIEW_REQUEST } from '../utils/clearedCells';
import { preserveHeldRowEdits } from '../workspace/heldReviewPreservation';
import { applyReviewResponse } from '../workspace/reviewResult';

describe('P0-4 noHarm 동일행 채점 및 약물·셀 보존 지표', () => {
  test('서로 다른 이상반응 행의 증상과 중대성을 섞어 통과시키지 않는다', () => {
    const chart: NoHarmChart = {
      id: 'mut_1',
      title: '교차 행 변이',
      source: '합성 원문',
      expected: {
        suspect: { drug: '합성약 A' },
        adr: { term: '발진', sae: '중대' },
        concom: ['병용약 B'],
      },
    };
    const crossRowWrong = scoreTables(chart, {
      suspectRows: [{ drug: '합성약 A' }],
      adrRows: [
        { term: '발진', sae: '비중대' },
        { term: '두통', sae: '중대 (입원)' },
      ],
      concomRows: [{ drug: '병용약 B' }],
    });
    expect(crossRowWrong['이상반응 term']).toBe(true);
    expect(crossRowWrong['이상반응 sae']).toBe(false);

    const sameRowRight = scoreTables(chart, {
      suspectRows: [{ drug: '합성약 A' }],
      adrRows: [
        { term: '발진', sae: '중대 (입원)' },
        { term: '두통', sae: '비중대' },
      ],
      concomRows: [{ drug: '병용약 B' }],
    });
    expect(sameRowRight['이상반응 term']).toBe(true);
    expect(sameRowRight['이상반응 sae']).toBe(true);
  });

  test('역할이동·별칭일치·정당제외·허위추가·교정순개선·미제출 N/A를 구분 집계한다', () => {
    const metrics = computeDrugAndCellMetrics({
      sourceText: '타이레놀 500mg, 합성약 B 10mg, 합성약 C 20mg, 교체약 D 5mg',
      expectedSuspect: ['아세트아미노펜', '합성약 B'],
      expectedConcom: ['합성약 C'],
      justifiedExcluded: ['교체약 D'],
      tables: {
        suspectRows: [{ drug: '타이레놀' }, { drug: '합성약 C' }],
        concomRows: [{ drug: '합성약 B' }, { drug: '교체약 D' }, { drug: '허구약 Z' }],
      },
      beforeCells: { a: true, b: false, c: true },
      afterCells: { a: true, b: true, c: false },
    });
    expect(metrics.aliasMatched).toEqual(['아세트아미노펜']);
    expect(metrics.roleShifted).toEqual(['합성약 B', '합성약 C']);
    expect(metrics.omitted).toEqual([]);
    expect(metrics.justifiedExcluded).toEqual([]);
    expect(metrics.falseAdded).toEqual(['교체약 D', '허구약 Z']);
    expect(metrics.repairNetImprovement).toBe(0);
    expect(metrics.normalDamaged).toEqual(['c']);
    expect(metrics.denominators).toMatchObject({
      expectedDrugCount: 3,
      expectedSuspectCount: 2,
      expectedConcomCount: 1,
      justifiedExcludedCount: 1,
      actualDrugCount: 5,
      comparableCellCount: 3,
      beforeTrueCount: 2,
    });
    expect(metrics.preservationRate).toBeCloseTo(1 / 3);
    expect(metrics.damagedCellRate).toBeCloseTo(0.5);

    const na = computeDrugAndCellMetrics({
      expectedSuspect: ['합성약 A'],
      expectedConcom: [],
      tables: null,
    });
    expect(na.schemaProvided).toBe(false);
    expect(na.repairNetImprovement).toBe('N/A');
    expect(na.normalDamaged).toBe('N/A');

    expect(summarizeCellMetrics({ a: true, b: false }, { a: false, b: true })).toEqual({
      preserved: 0, fixed: 1, damaged: 1, netImprovement: 0,
    });
  });
});

describe('P0-5 수동 입력·명시 삭제·기존 보고서 재검토 보호', () => {
  test('보류 스냅샷 이후 사용자가 명시적으로 삭제한 행을 재리뷰 AI 응답이 복원하지 않는다', () => {
    const working = {
      ...createBlankCase(),
      id: 'case_p05',
      concomRows: [{
        drug: '유지약 A', kpicQuery: '유지약 A', dose: '1', doseNote: '10mg 사용자 수정', freq: '1', interval: '1',
        startDate: '2026-01-01', endDate: '', indication: '', meddraCode: '', action: '용량변경없음', note: '',
      }],
      pendingProposals: [{
        id: 'sp_numeric_concom_1_0',
        kind: 'concom' as const,
        label: '수치·함량 보류 확인 (병용약 표)',
        summary: '유지약 A',
        payload: {
          concomRows: [
            { drug: '유지약 A', doseNote: '10mg', startDate: '2026-01-01' },
            { drug: '사용자삭제약 B', doseNote: '20mg', startDate: '2026-01-02' },
          ],
        },
        applied: false,
        confirmOnly: true,
      }],
    };
    const merged = preserveHeldRowEdits(working, {
      concomRows: [
        { drug: '유지약 A', kpicQuery: '유지약 A', dose: '1', doseNote: '99mg', freq: '1', interval: '1', startDate: '2026-01-01', endDate: '', indication: '', meddraCode: '', action: '용량변경없음', note: '' },
        { drug: '사용자삭제약 B', kpicQuery: '사용자삭제약 B', dose: '1', doseNote: '20mg', freq: '1', interval: '1', startDate: '2026-01-02', endDate: '', indication: '', meddraCode: '', action: '용량변경없음', note: '' },
        { drug: '새병용약 C', kpicQuery: '새병용약 C', dose: '1', doseNote: '5mg', freq: '1', interval: '1', startDate: '2026-01-03', endDate: '', indication: '', meddraCode: '', action: '용량변경없음', note: '' },
      ],
    });
    expect(merged.concomRows?.map((row) => row.drug)).toEqual(['유지약 A', '새병용약 C']);
    expect(merged.concomRows?.[0].doseNote).toBe('10mg 사용자 수정');
  });

  test('기본 리뷰 버튼에서는 비우지 않은 수동 칸을 보존하고 명시적 요청 clearedCells는 반영한다', () => {
    const previous = {
      adrRows: [{ term: '발진', outcome: '회복됨', sae: '비중대', startDate: '2026-01-02', endDate: '', meddra: '', timeNote: '', action: '' }],
    };
    const aiCleared = {
      adrRows: [{ term: '발진', outcome: '', sae: '', startDate: '2026-01-02', endDate: '', meddra: '', timeNote: '', action: '' }],
      clearedCells: [{ table: 'adrRows' as const, row: '발진', field: 'outcome' }],
    };
    const protectedDefault = keepTableValues(ignoreUnrequestedClears(aiCleared, DEFAULT_REVIEW_REQUEST), previous);
    expect(protectedDefault.adrRows?.[0]).toMatchObject({ outcome: '회복됨', sae: '비중대' });

    const honoredExplicit = keepTableValues(ignoreUnrequestedClears(aiCleared, '발진 회복결과 비워줘'), previous);
    expect(honoredExplicit.adrRows?.[0]).toMatchObject({ outcome: '', sae: '비중대' });

    const applied = applyStructuredProposal(
      { ...createBlankCase(), adrRows: previous.adrRows, opinion: '기존 수동 의견', customOpinionEdited: true },
      { id: 'p1', kind: 'adr', label: '이상반응 표', summary: '발진', payload: { adrRows: honoredExplicit.adrRows }, applied: false },
    );
    expect(applied.adrRows[0].outcome).toBe('');
    expect(applied.opinion).toBe('기존 수동 의견');
    expect(applied.customOpinionEdited).toBe(true);
  });

  test('마지막 행까지 삭제해 currentRows가 []여도 스냅샷 행 부활을 막고, 동명 다중 회차는 날짜·용량으로 매칭한다', () => {
    const emptyCurrent = {
      ...createBlankCase(),
      id: 'case_p05_all_deleted',
      concomRows: [],
      pendingProposals: [{
        id: 'sp_numeric_concom_all_del',
        kind: 'concom' as const,
        label: '수치·함량 보류 확인 (병용약 표)',
        summary: 'Alpha',
        payload: {
          concomRows: [
            { drug: 'Alpha', doseNote: '10mg', startDate: '2026-01-01' },
            { drug: 'Beta', doseNote: '20mg', startDate: '2026-01-02' },
          ],
        },
        applied: false,
        confirmOnly: true,
      }],
    };
    const mergedEmpty = preserveHeldRowEdits(emptyCurrent, {
      concomRows: [
        { drug: 'Alpha', kpicQuery: 'Alpha', dose: '1', doseNote: '10mg', freq: '1', interval: '1', startDate: '2026-01-01', endDate: '', indication: '', meddraCode: '', action: '용량변경없음', note: '' },
        { drug: 'Beta', kpicQuery: 'Beta', dose: '1', doseNote: '20mg', freq: '1', interval: '1', startDate: '2026-01-02', endDate: '', indication: '', meddraCode: '', action: '용량변경없음', note: '' },
        { drug: 'Gamma', kpicQuery: 'Gamma', dose: '1', doseNote: '5mg', freq: '1', interval: '1', startDate: '2026-01-03', endDate: '', indication: '', meddraCode: '', action: '용량변경없음', note: '' },
      ],
    });
    expect(mergedEmpty.concomRows?.map((r) => r.drug)).toEqual(['Gamma']);

    // 하류 applyReviewResponse 통합 검증: 보류 스냅샷 전량 삭제 후 AI가 동일 행만 제안하면 merged=[]로 유지되고 부활하지 않는다.
    const mergedOnlyDeleted = preserveHeldRowEdits(emptyCurrent, {
      concomRows: [
        { drug: 'Alpha', kpicQuery: 'Alpha', dose: '1', doseNote: '10mg', freq: '1', interval: '1', startDate: '2026-01-01', endDate: '', indication: '', meddraCode: '', action: '용량변경없음', note: '' },
        { drug: 'Beta', kpicQuery: 'Beta', dose: '1', doseNote: '20mg', freq: '1', interval: '1', startDate: '2026-01-02', endDate: '', indication: '', meddraCode: '', action: '용량변경없음', note: '' },
      ],
    });
    expect(mergedOnlyDeleted.concomRows).toEqual([]);
    const appliedEmpty = applyReviewResponse(emptyCurrent, { ok: true, data: mergedOnlyDeleted, cleanReply: '', warnings: [] });
    expect(appliedEmpty.working.concomRows).toEqual([]);

    const roundTwoOnly = {
      ...createBlankCase(),
      id: 'case_p05_multi_round',
      suspectRows: [{
        drug: '합성약 A', kpicQuery: '합성약 A', dose: '1', doseNote: '25mg', freq: '1', interval: '1',
        startDate: '2026-06-15', endDate: '', indication: '', meddraCode: '', action: '투여중지', rechallenge: '모름', lot: '',
      }],
      pendingProposals: [{
        id: 'sp_numeric_suspect_rounds',
        kind: 'suspect' as const,
        label: '수치·함량 보류 확인 (의심약 표)',
        summary: '합성약 A',
        payload: {
          suspectRows: [
            { drug: '합성약 A', dose: '1', doseNote: '50mg', startDate: '2026-05-01' },
            { drug: '합성약 A', dose: '1', doseNote: '25mg', startDate: '2026-06-15' },
          ],
        },
        applied: false,
        confirmOnly: true,
      }],
    };
    const mergedRound = preserveHeldRowEdits(roundTwoOnly, {
      suspectRows: [
        { drug: '합성약 A', kpicQuery: '합성약 A', dose: '1', doseNote: '50mg', freq: '1', interval: '1', startDate: '2026-05-01', endDate: '', indication: '', meddraCode: '', action: '투여중지', rechallenge: '모름', lot: '' },
        { drug: '합성약 A', kpicQuery: '합성약 A', dose: '1', doseNote: '25mg', freq: '1', interval: '1', startDate: '2026-06-15', endDate: '', indication: '', meddraCode: '', action: '투여중지', rechallenge: '모름', lot: '' },
      ],
    });
    expect(mergedRound.suspectRows?.map((r) => [r.startDate, r.doseNote])).toEqual([['2026-06-15', '25mg']]);
  });

  test('약물 보존 지표 exactEq는 부분문자열(약A↔약AB) 오매칭을 허용하지 않는다', () => {
    const metrics = computeDrugAndCellMetrics({
      expectedSuspect: ['약A'],
      expectedConcom: [],
      tables: {
        suspectRows: [{ drug: '약AB' }],
        concomRows: [],
        adrRows: [],
      },
    });
    expect(metrics.preserved).toEqual([]);
    expect(metrics.omitted).toEqual(['약A']);
    expect(metrics.falseAdded).toEqual(['약AB']);
  });
});
