import { describe, expect, test, vi } from 'vitest';
import { createBlankCase, DEFAULT_REPORT_CONFIG } from '../data/seedCases';
import type { AdrCase, AdrRow, ConcomRow, SuspectRow } from '../types/adr';
import { parseAdrUpdateResponse } from '../domain/adrUpdate';
import { indexEmrLocal, saveEmrIndexLocal } from '../domain/emrIndex/index';
import { attachFallbackEvidenceSpans } from '../workspace/ai/evidenceSpanFallback';
import { runLongEmrPipeline } from '../workspace/ai/longEmrPipeline';
import { callReviewAi } from '../workspace/ai/reviewAiCall';

const RAW = [
  '외래경과 작성과: 내과 (2026-12-01)',
  'Chest pain: 합성 등과 종아리에 근육통',
  'ROS: 발진 없음',
  'Zocor 20mg tab* (simvastatin) 1 tab [P.O] 1일 1회',
  '',
].join('\n');

const adr = (term: string): AdrRow => ({
  term, meddra: '', startDate: '', endDate: '', timeNote: '', outcome: '', sae: '비중대', action: '',
});
const suspect = (drug: string): SuspectRow => ({
  drug, kpicQuery: '', dose: '1', doseNote: '20mg', freq: '1', interval: '1',
  startDate: '', endDate: '', indication: '', meddraCode: '', action: '투여중지', rechallenge: '모름', lot: '',
});
const concom = (drug: string): ConcomRow => ({
  drug, kpicQuery: '', dose: '1', doseNote: '', freq: '1', interval: '1',
  startDate: '', endDate: '', indication: '', meddraCode: '', action: '용량변경없음', note: '',
});

describe('패스트패스 표 행 원문 스팬 보완', () => {
  test('표기 변형이 있어도 긍정 문맥 원문 스팬을 결정론적으로 연결한다', () => {
    const doc = indexEmrLocal(RAW, 'case_span_fallback', { primaryDept: '내과', referenceDate: '2026-12-16' });
    const rows = {
      adrRows: [adr('종아리 근육통')],
      suspectRows: [suspect('Zocor 20mg정 (simvastatin)')],
      concomRows: [concom('Zocor 20mg tab* (simvastatin)')],
    };
    attachFallbackEvidenceSpans(doc, rows);
    const adrSpans = rows.adrRows[0].evidenceSpans ?? [];
    expect(adrSpans.length).toBeGreaterThan(0);
    const adrSpan = doc.spans.find((span) => span.spanId === adrSpans[0].spanId);
    expect(adrSpan?.rawExcerpt).toContain('근육통');
    expect(adrSpan?.rawExcerpt).toContain(adrSpans[0].quote ?? '');
    expect(rows.suspectRows[0].evidenceSpans?.length).toBeGreaterThan(0);
    expect(rows.suspectRows[0].evidenceSpans?.[0].quote ?? '').toBeTruthy();
    expect(rows.concomRows[0].evidenceSpans?.length).toBeGreaterThan(0);
  });

  test('부정·과거력 문맥 스팬만 있는 용어에는 연결하지 않고 기존 근거는 보존한다', () => {
    const doc = indexEmrLocal(RAW, 'case_span_fallback_neg', { primaryDept: '내과', referenceDate: '2026-12-16' });
    const negativeRows = { adrRows: [adr('발진')] };
    attachFallbackEvidenceSpans(doc, negativeRows);
    expect(negativeRows.adrRows[0].evidenceSpans).toBeUndefined();

    const existing = [{ spanId: 'S9999', quote: '기존 근거' }];
    const kept = { adrRows: [{ ...adr('종아리 근육통'), evidenceSpans: existing }] };
    attachFallbackEvidenceSpans(doc, kept);
    expect(kept.adrRows[0].evidenceSpans).toEqual(existing);
    expect(() => attachFallbackEvidenceSpans(null, { adrRows: [adr('종아리 근육통')] })).not.toThrow();
  });

  test('분해 파이프라인 출력 행에도 빠진 원문 스팬을 보완한다', async () => {
    const doc = indexEmrLocal(RAW, 'case_span_fallback_pipeline', { primaryDept: '내과', referenceDate: '2026-12-16' });
    const output = await runLongEmrPipeline({
      rawEmr: RAW,
      caseId: 'case_span_fallback_pipeline',
      reportConfig: DEFAULT_REPORT_CONFIG,
      doc,
      callAi: async (_prompt, meta) => {
        if (meta.stage === 'extract' || meta.stage === 'repair') {
          return JSON.stringify({
            adrRows: [{ ...adr('종아리 근육통'), startDate: '2026-12-01' }],
            suspectRows: [{ ...suspect('Zocor 20mg정 (simvastatin)'), startDate: '2026-11-27' }],
            concomRows: [],
          });
        }
        return JSON.stringify({ opinion: '합성 검토의견입니다.', causality: { who: 'Possible (가능함)' } });
      },
    });
    expect(output.rows.adrRows[0].evidenceSpans?.length).toBeGreaterThan(0);
    expect(output.rows.suspectRows[0].evidenceSpans?.length).toBeGreaterThan(0);
  });

  test('단문 리뷰 응답에 evidenceSpans가 없어도 저장 전 원문 스팬을 채운다', async () => {
    const raw = 'Chest pain: 합성 등과 종아리에 근육통\n';
    const caseId = 'case_span_fallback_single';
    saveEmrIndexLocal(indexEmrLocal(raw, caseId, { primaryDept: '내과', referenceDate: '2026-12-16' }));
    const reply = '```adr-update\n' + JSON.stringify({
      adrRows: [{ ...adr('종아리 근육통'), startDate: '2026-12-01' }],
      suspectRows: [], concomRows: [], opinion: '합성 검토의견입니다.',
    }) + '\n```';
    const parsed = parseAdrUpdateResponse(reply);
    expect(parsed.ok).toBe(true);
    const working: AdrCase = { ...createBlankCase(), id: caseId, isBlank: false, rawEmr: raw, detail: '합성 본문' };
    const result = await callReviewAi({
      working,
      userPrompt: '리뷰해 주세요.',
      reportConfig: DEFAULT_REPORT_CONFIG,
      caseRules: [],
      policy: 'clinical',
      userRefs: [],
      pathBCases: [],
      evidence: [],
      confirmedAnswers: [],
      llmConfig: {
        provider: 'openAiApi', model: '', ollamaLocalUrl: '', ollamaCloudUrl: '',
        customBaseUrl: '', maskPhiForCloud: false, confirmPhiBeforeSend: false,
        enabledProviders: [], visibleModels: {}, reasoningEffort: 'auto',
      },
      providerStatuses: [],
      signal: new AbortController().signal,
      reportProgress: vi.fn(),
      onAttempt: vi.fn(),
      callAiWithAdrJsonRetry: async () => ({
        live: { ok: true, data: { reply, providerUsed: 'test', phiMasked: false } },
        parsed,
      }),
    });
    expect(result.parsed?.ok).toBe(true);
    if (result.parsed?.ok) {
      expect(result.parsed.data.adrRows?.[0]?.evidenceSpans?.length).toBeGreaterThan(0);
    }
  });
});
