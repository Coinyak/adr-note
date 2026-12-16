import { describe, expect, test, vi } from 'vitest';
import { createBlankCase, DEFAULT_REPORT_CONFIG } from '../data/seedCases';
import type { AdrCase } from '../types/adr';
import { applyA4WritingDraft } from '../utils/a4Writing';
import { buildCheckpointSnapshot, restoreCheckpointWithRaw } from '../workspace/emrSourceBridge';
import { runProofreading } from '../workspace/proofreadingRun';
import { reconcileOpinionCausality } from '../domain/evalChecklistOpinion';
import { assembleChatPrompt } from '../workspace/ai/chatPromptAssembly';
import { indexEmrLocal, saveEmrIndexLocal } from '../domain/emrIndex/index';

describe('Phase 0A/1 integration guards', () => {
  test('applyA4WritingDraft preserves directly pasted EMR in rawEmr before replacing detail', () => {
    const c = createBlankCase();
    c.detail = '직접 붙여넣은 합성 EMR 원문: 합성약 A 10mg 투여 후 발진.';
    c.rawEmr = '';
    const next = applyA4WritingDraft(c, '합성 요약 초안');
    expect(next.detail).toBe('합성 요약 초안');
    expect(next.originalDetail).toBe('합성 요약 초안');
    expect(next.rawEmr).toContain('직접 붙여넣은 합성 EMR 원문');
  });

  test('checkpoint snapshot omits rawEmr when emrSourceId exists and restore keeps current raw source', () => {
    const c: AdrCase = {
      ...createBlankCase(),
      id: 'case_ckpt',
      rawEmr: 'X'.repeat(100_000),
      emrSourceId: 'emr_source_1',
    };
    const snapshot = buildCheckpointSnapshot(c);
    expect(snapshot.rawEmr).toBe('');
    expect(snapshot.emrSourceId).toBe('emr_source_1');
    const restored = restoreCheckpointWithRaw({ ...c, rawEmr: '현재 원문' }, snapshot);
    expect(restored.rawEmr).toBe('현재 원문');
    const withoutSource = buildCheckpointSnapshot({ ...c, emrSourceId: undefined });
    expect(withoutSource.rawEmr).toHaveLength(100_000);
  });

  test('default proofreading user prompt does not resend the body already in the system prompt', async () => {
    const source = createBlankCase();
    source.detail = 'PROOFREAD_UNIQUE_DETAIL_MARKER 합성 본문이며 처방 대조가 필요하다.';
    const requests: Array<{ userPrompt: string; systemPrompt: string }> = [];
    const call = vi.fn(async (request: { userPrompt: string; systemPrompt: string }) => {
      requests.push(request);
      return {
        live: { ok: true as const, data: { reply: '', providerUsed: 'test', modelUsed: 'test', phiMasked: false } },
        parsed: { ok: true as const, data: { revisedDetail: '정리된 합성 본문' }, warnings: [], cleanReply: '' },
      };
    });
    await runProofreading({
      snapshot: source,
      dictionary: [],
      systemPrompt: 'system context with detail',
      signal: new AbortController().signal,
    }, call);
    expect(call).toHaveBeenCalledTimes(1);
    expect(requests[0].userPrompt).not.toContain('PROOFREAD_UNIQUE_DETAIL_MARKER');
    expect(requests[0].userPrompt).toContain('revisedDetail');
  });

  test('reconcileOpinionCausality maps multi-pair sentences and applies only on evaluator choice', () => {
    const summary = {
      ...createBlankCase().evalSummary,
      who: 'Possible (가능함)',
      kor: '4점 (Possible)',
      naranjo: '4점 (Possible)',
      pairEvals: [
        {
          id: 'p1', term: '발진', drug: '합성약 A', who: 'Possible (가능함)',
          kor: '4점 (Possible)', naranjo: '4점 (Possible)', ctcae: 'G1', sae: '비중대', outcome: '',
        },
        {
          id: 'p2', term: '두통', drug: '합성약 B', who: 'Certain (확실함)',
          kor: '13점 (Certain)', naranjo: '9점 (Definite)', ctcae: 'G1', sae: '비중대', outcome: '',
        },
      ],
    };
    const opinion = '합성약 A는 WHO-UMC Certain으로 판단한다. 합성약 B는 WHO-UMC Certain으로 판단한다.';
    const warnOnly = reconcileOpinionCausality(opinion, summary);
    expect(warnOnly.opinion).toBe(opinion);
    expect(warnOnly.conflicts).toHaveLength(1);
    expect(warnOnly.conflicts[0]).toMatchObject({ drug: '합성약 A', field: 'who', found: 'Certain', expected: 'Possible (가능함)', applied: false });
    expect(warnOnly.warnings.join(' ')).toContain('합성약 A');
    const applied = reconcileOpinionCausality(opinion, summary, { apply: true });
    expect(applied.conflicts[0].applied).toBe(true);
    expect(applied.opinion).toContain('합성약 A는 WHO-UMC Possible으로 판단한다');
    expect(applied.opinion).toContain('합성약 B는 WHO-UMC Certain으로 판단한다');
  });

  test('chat assembly dynamically re-pulls folded spans from a long EMR index', async () => {
    let raw = '';
    while (raw.length < 9_500) raw += '외래경과 작성과: 내과 (2026-12-01)\nBP 120/80\n\n';
    raw += 'ROS: CHAT_REPULL_FOLDED_MARKER 발진 없음\n';
    const c = { ...createBlankCase(), id: 'case_chat_repull', isBlank: false, rawEmr: raw, detail: '합성 본문' };
    const doc = indexEmrLocal(raw, c.id, { primaryDept: '내과', referenceDate: '2026-12-16' });
    saveEmrIndexLocal(doc);
    const pending = assembleChatPrompt({
      text: 'CHAT_REPULL_FOLDED_MARKER 내용 설명해줘',
      intent: 'question',
      readOnlyRequest: true,
      caseContextQuestion: true,
      effectiveScope: 'ask',
      reportConfig: DEFAULT_REPORT_CONFIG,
      policy: 'clinical',
      caseReportRules: [],
      targetCaseSnap: c,
      currentMessages: [],
      medicalTerms: { medical: false },
      userRefs: [],
      pathBCases: [],
      fetchLiteratureSafe: async () => [],
      signal: new AbortController().signal,
      llmConfig: { provider: 'auto', model: '', ollamaLocalUrl: '', ollamaCloudUrl: '', customBaseUrl: '', maskPhiForCloud: true },
      providerStatuses: [],
      hasImages: false,
      contextPrompt: '',
      shouldContinue: () => true,
    });
    const result = pending instanceof Promise ? await pending : pending;
    expect(result).not.toBeNull();
    expect(result!.systemPrompt).toContain('[온디맨드 원문 재조회');
    expect(result!.systemPrompt).toContain('CHAT_REPULL_FOLDED_MARKER');
    expect(result!.systemPrompt).toContain('접힘');
  });
});
