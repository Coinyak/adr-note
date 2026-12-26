import { describe, expect, test, vi } from 'vitest';
import { createBlankCase, DEFAULT_REPORT_CONFIG } from '../data/seedCases';
import { indexEmrLocal } from '../domain/emrIndex/index';
import type { AdrCase, LiteratureItem, LlmConfig, SuspectRow } from '../types/adr';
import { callReviewAi } from '../workspace/ai/reviewAiCall';
import { resolveStepBLiteraturePlan } from '../workspace/ai/reviewLiterature';
import type { EvidenceFetchResult } from '../workspace/useCaseEvidence';

const llmConfig: LlmConfig = {
  provider: 'openAiApi', model: 'test-model', ollamaLocalUrl: '', ollamaCloudUrl: '',
  customBaseUrl: '', maskPhiForCloud: true,
};

const makeSuspect = (drug: string, over: Partial<SuspectRow> = {}): SuspectRow => ({
  drug, kpicQuery: '', dose: '1', doseNote: '', freq: '1', interval: '1',
  startDate: '2026-11-01', endDate: '', indication: '', meddraCode: '',
  action: '투여중지', rechallenge: '모름', lot: '', ...over,
});

const makeLit = (drug: string, quote: string): LiteratureItem => ({
  drug, role: '1순위 · 테스트', status: '실시간 확인됨 ✓', quote,
  sourceLabel: '식약처 공식', url: 'https://example.test/lit',
});

function longSyntheticEmr(): string {
  const unit = '2026-12-01 합성약 A 10mg과 합성약 B 50mg 투여 후 발진 발생.\n';
  return unit.repeat(Math.ceil(8200 / unit.length));
}

describe('PR B1: 무효화된 Step B 문헌 결과의 Step C·저장 오염 차단', () => {
  test('Step B 결과가 최신 요청이 아니면 Step C 프롬프트·literatureFetch·queriedKeys에 반영하지 않는다', async () => {
    const raw = longSyntheticEmr();
    const caseId = 'case_b1_stale_stepb';
    const doc = indexEmrLocal(raw, caseId, { referenceDate: '2026-12-16' });
    const span = doc.spans[0];
    const quote = span.rawExcerpt.trim().slice(0, 10);
    const litA = makeLit('합성약 A 10mg', 'OFFICIAL_A_EVIDENCE');
    const staleLitB = makeLit('합성약 B 50mg', 'STALE_B_EVIDENCE_DO_NOT_USE');

    const opinionPrompts: string[] = [];
    const fetchEvidenceForCase = vi.fn(async (): Promise<EvidenceFetchResult> => ({
      items: [staleLitB],
      caseId,
      requestId: 1,
      queriedKeys: ['합성약 b 50mg::'],
      failedTargets: [{ key: '합성약 b 50mg::', drugQuery: '합성약 B 50mg', displayDrug: '합성약 B 50mg' }],
    }));

    const working: AdrCase = {
      ...createBlankCase(),
      id: caseId,
      isBlank: false,
      rawEmr: raw,
      detail: '합성 본문',
      suspectRows: [makeSuspect('합성약 A 10mg')],
    };

    const result = await callReviewAi({
      working,
      userPrompt: '리뷰해 주세요.',
      reportConfig: DEFAULT_REPORT_CONFIG,
      caseRules: [],
      policy: 'clinical',
      userRefs: [],
      pathBCases: [],
      evidence: [litA],
      queriedLiteratureKeys: new Set(['합성약 a 10mg::']),
      confirmedAnswers: [],
      llmConfig,
      providerStatuses: [],
      signal: new AbortController().signal,
      reportProgress: vi.fn(),
      onAttempt: vi.fn(),
      callAiWithAdrJsonRetry: vi.fn(),
      fetchEvidenceForCase,
      isLatestEvidenceResult: (res) => res.requestId === 2,
      sendChatRequest: vi.fn(async (req) => {
        if (req.userPrompt.includes('검토의견 합성기')) {
          opinionPrompts.push(req.userPrompt);
          return {
            ok: true as const,
            data: {
              reply: JSON.stringify({ opinion: '합성약 A 문헌만 참고했습니다.', causality: { who: 'Possible (가능함)' } }),
              providerUsed: 'synthetic', modelUsed: 'fixed', phiMasked: true,
            },
          };
        }
        return {
          ok: true as const,
          data: {
            reply: JSON.stringify({
              adrRows: [{ term: '발진', startDate: '2026-12-02', endDate: '', outcome: '회복중', sae: '비중대', action: '', evidenceSpans: [{ spanId: span.spanId, quote }] }],
              suspectRows: [
                { ...makeSuspect('합성약 A 10mg'), evidenceSpans: [{ spanId: span.spanId, quote }] },
                { ...makeSuspect('합성약 B 50mg'), evidenceSpans: [{ spanId: span.spanId, quote }] },
              ],
              concomRows: [],
              clinicalReasoning: { onset: '투여 후 발진' },
              questions: [],
            }),
            providerUsed: 'synthetic', modelUsed: 'fixed', phiMasked: true,
          },
        };
      }),
    });

    expect(fetchEvidenceForCase).toHaveBeenCalledTimes(1);
    expect(result.literatureFetch).toBeUndefined();
    expect(opinionPrompts).toHaveLength(1);
    expect(opinionPrompts[0]).toContain('OFFICIAL_A_EVIDENCE');
    expect(opinionPrompts[0]).not.toContain('STALE_B_EVIDENCE_DO_NOT_USE');
  });
});

describe('PR B2: 제형·함량·회사·제품 변형이 다른 의심약은 기존 문헌으로 덮지 않는다', () => {
  test('합성약정 5mg 문헌이 있어도 합성약주 5mg·합성약정 10mg은 추가 조회 대상이다', () => {
    const existingTab5 = [makeLit('합성약정 5mg', '합성약정 5mg 허가사항 발진')];
    expect(resolveStepBLiteraturePlan([makeSuspect('합성약주 5mg')], existingTab5).missingKeys).toHaveLength(1);
    expect(resolveStepBLiteraturePlan([makeSuspect('합성약정 10mg')], existingTab5).missingKeys).toHaveLength(1);
    expect(resolveStepBLiteraturePlan([makeSuspect('합성약정 5mg')], existingTab5).missingKeys).toEqual([]);
  });

  test('변형 사례: 제조사·서방 변형·다른 함량/제형은 재조회하고 성분 공통 OpenFDA 근거는 재사용한다', () => {
    const existing = [makeLit('가나다제약 신약서방정 10mg', '신약서방정 10mg 허가사항')];
    expect(resolveStepBLiteraturePlan([makeSuspect('가나다제약 신약정 10mg')], existing).missingKeys).toHaveLength(1);
    expect(resolveStepBLiteraturePlan([makeSuspect('가나다제약 신약서방정 20mg')], existing).missingKeys).toHaveLength(1);
    expect(resolveStepBLiteraturePlan([makeSuspect('라마바제약 신약서방정 10mg')], existing).missingKeys).toHaveLength(1);
    expect(resolveStepBLiteraturePlan([makeSuspect('가나다제약 신약서방정 10mg')], existing).missingKeys).toEqual([]);

    const genericRef = [makeLit('vancomycin (OpenFDA)', 'FDA label rash')];
    expect(resolveStepBLiteraturePlan([makeSuspect('반코마이신주 1g')], genericRef).missingKeys).toEqual([]);
  });
});
