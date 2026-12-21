import { describe, expect, test } from 'vitest';
import { createBlankCase } from '../data/seedCases';
import type { AdrCase } from '../types/adr';
import { appliedClarificationQuestionIds, summarizeCaseApplyStatus } from '../workspace/applySummary';

describe('workspace/applySummary', () => {
  test('문장 첨삭·표 구조화·본문 정리본·의심약 선택·확인 질문·복원 지점 상태를 통합 집계한다', () => {
    const base = createBlankCase();
    const c: AdrCase = {
      ...base,
      detail: '합성약 알파 투여 후 발진이 발생하였다.',
      suspectRows: [
        {
          drug: '합성약 알파', kpicQuery: '합성약 알파', dose: '100mg', doseNote: '', freq: '1', interval: '1',
          startDate: '2026-11-01', endDate: '', indication: '', meddraCode: '', action: '투여중지', rechallenge: '', lot: '',
        },
      ],
      fixes: [
        { id: 'f1', offset: 0, orig: '발생햇다', sugg: '발생하였다', type: 'spell', typeLabel: '맞춤법', desc: '맞춤법', applied: true, dictAdded: false, appliedTo: 'detail' },
        { id: 'f2', offset: 10, orig: '투약함', sugg: '투약하였다', type: 'spell', typeLabel: '문체', desc: '문체', applied: false, dictAdded: false, appliedTo: null },
      ],
      pendingProposals: [
        { id: 'p_adr', kind: 'adr', label: '이상반응', summary: '이상반응 1건', payload: {}, applied: true },
        { id: 'p_susp', kind: 'suspect', label: '의심약', summary: '의심약 1건', payload: {}, applied: false },
        { id: 'p_det', kind: 'detail', label: '본문 정리본', summary: '본문 정리본', payload: { detail: '정리본' }, applied: false },
      ],
      editQuestionItems: [
        {
          id: 'q_applied',
          question: '약물명 확인?',
          status: 'answered',
          resolved: true,
          selectedOption: '합성약 알파',
          options: [
            {
              label: '합성약 알파',
              value: '합성약 알파',
              preview: { target: 'detail', field: 'detail', before: '약물 A', after: '합성약 알파' },
            },
          ],
        },
        {
          id: 'q_pending_apply',
          question: '용량 확인?',
          status: 'answered',
          resolved: true,
          selectedOption: '200mg',
          options: [
            {
              label: '200mg',
              value: '200mg',
              preview: { target: 'suspect', field: 'dose', rowKey: '합성약 알파', before: '100mg', after: '200mg' },
            },
          ],
        },
        {
          id: 'q_attr',
          question: '의심약 선택?',
          slot: 'attribution',
          status: 'deferred',
          resolved: false,
          options: [{ label: '합성약 알파', value: '합성약 알파' }],
        },
      ],
      checkpoints: [
        {
          id: 'cp1',
          caseId: base.id,
          createdAt: '2026-12-14T00:00:00.000Z',
          reason: 'ai_detail_apply',
          label: '표·문장 일괄 적용 전',
          restoredAt: '2026-12-14T01:00:00.000Z',
          snapshot: base,
        },
      ],
    };

    const appliedIds = appliedClarificationQuestionIds(c);
    expect(appliedIds.size).toBe(1);

    const summary = summarizeCaseApplyStatus(c);
    expect(summary.sentenceFixes).toEqual({ total: 2, applied: 1, pending: 1 });
    expect(summary.tableProposals).toEqual({ total: 2, applied: 1, pending: 1, rejected: 0 });
    expect(summary.revisedDetail).toEqual({ total: 1, applied: 0, pending: 1, rejected: 0 });
    expect(summary.clarifications).toEqual({
      total: 3,
      applied: 1,
      pendingApply: 1,
      answeredNoPreview: 0,
      deferred: 1,
      open: 0,
    });
    expect(summary.suspectSelection).toEqual({
      selectedDrugs: ['합성약 알파'],
      pendingProposalCount: 1,
      openAttributionCount: 1,
    });
    expect(summary.checkpointCount).toBe(1);
    expect(summary.restoredCheckpointCount).toBe(1);
  });
});

describe('workspace/applySummary 확인 전용 수치 보류 제안', () => {
  test('일괄 적용에서 제외된 확인 전용 표·의견 제안도 반영 현황 대기 건수에 포함한다', () => {
    const base = createBlankCase();
    const summary = summarizeCaseApplyStatus({
      ...base,
      pendingProposals: [
        { id: 'sp_numeric_suspect_1_0', kind: 'suspect', label: '수치 보류', summary: '의심약', payload: {}, applied: false, confirmOnly: true },
        { id: 'sp_numeric_opinion_1', kind: 'opinion', label: '수치 보류', summary: '의견', payload: {}, applied: false, confirmOnly: true },
        { id: 'sp_detail_1', kind: 'detail', label: '정리본', summary: '본문', payload: {}, applied: false },
      ],
    });
    expect(summary.tableProposals).toEqual({ total: 2, applied: 0, pending: 2, rejected: 0 });
    expect(summary.revisedDetail).toEqual({ total: 1, applied: 0, pending: 1, rejected: 0 });
    expect(summary.suspectSelection.pendingProposalCount).toBe(1);
  });
});
