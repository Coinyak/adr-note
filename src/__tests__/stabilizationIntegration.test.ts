import { describe, expect, test, vi } from 'vitest';
import { createBlankCase, DEFAULT_REPORT_CONFIG } from '../data/seedCases';
import { parseAdrUpdateResponse } from '../domain/adrUpdate';
import { indexEmrLocal } from '../domain/emrIndex/index';
import type { AdrCase } from '../types/adr';
import { callReviewAi } from '../workspace/ai/reviewAiCall';
import { runLongEmrPipeline } from '../workspace/ai/longEmrPipeline';
import { buildKaersReportText, kaersCopyWarnings } from '../workspace/kaersReportText';

function makeCase(over: Partial<AdrCase> = {}): AdrCase {
  return {
    ...createBlankCase(),
    id: 'case_stabilization_integration',
    isBlank: false,
    rawEmr: '2026-12-01 합성약 A 10mg 투여. 2026-12-02 발진 발생. 환자 ALT 45 U/L, SCr 1.0 mg/dL 확인. 중단 후 호전.',
    detail: '2026-12-01 합성약 A 10mg 투여. 2026-12-02 발진 발생. 환자 ALT 45 U/L, SCr 1.0 mg/dL 확인. 중단 후 호전.',
    suspectRows: [{
      drug: '합성약 A 10mg', kpicQuery: '합성약 A', dose: '10mg', doseNote: '10mg', freq: '1', interval: '1',
      startDate: '2026-12-01', endDate: '2026-12-02', indication: '', meddraCode: '',
      action: '투여중지', rechallenge: '모름', lot: '',
    }],
    adrRows: [{
      term: '발진', meddra: '', startDate: '2026-12-02', endDate: '', timeNote: '',
      outcome: '회복됨', sae: '비중대', action: '',
    }],
    ...over,
  };
}

function mockSingleReply(reply: string) {
  return vi.fn(async () => ({
    live: { ok: true as const, data: { reply, providerUsed: 'synthetic', modelUsed: 'fixed', phiMasked: false } },
    parsed: parseAdrUpdateResponse(reply),
  }));
}

describe('통합 회귀 검증 (#208 + #212 + #213 + #214 + #215)', () => {
  test('단문 singleReviewExecution: 예비·최종 V3에서 외부 문헌·사용자자료 수치를 보존하고 오귀속은 차단하며 도구 명칭 경계를 지킨다', async () => {
    const working = makeCase();
    const reportConfig = {
      ...DEFAULT_REPORT_CONFIG,
      customRules: [{ id: 'r_who', text: 'WHO-UMC 명칭은 빼줘', enabled: true }],
    };
    const evidence = [{
      drug: '합성약 A', role: '1순위', status: '실시간 확인됨 ✓',
      sourceLabel: '식약처 허가사항 — 합성약 A', quote: '발진이 보고됨. 문헌 보고: ALT 300 U/L 사례 있음.', url: '',
    }];
    const userRefs = [{
      id: 'u1', name: '참고자료', role: '보조 참고 (기준 아님)' as const,
      summary: '선행 연구 SCr 3.5 mg/dL 및 PMID 33333333 참고.',
    }];

    const goodReply = '```adr-update\n' + JSON.stringify({
      opinion: '합성약 A 10mg 허가사항에 발진이 기재되어 있다. 본 환자는 ALT 45 U/L, 문헌에서 ALT 300 U/L로 보고됨(PMID 33333333). 선행 연구에서 SCr 3.5 mg/dL 사례가 보고됨. WHO-UMC 가능함으로 평가함.',
      causality: { who: 'Possible (가능함)' },
    }) + '\n```';

    const okRes = await callReviewAi({
      working,
      userPrompt: '리뷰해 주세요.',
      reportConfig,
      caseRules: [],
      policy: 'clinical',
      userRefs,
      pathBCases: [],
      evidence,
      confirmedAnswers: [],
      llmConfig: { provider: 'openAiApi', model: 'fixed', ollamaLocalUrl: '', ollamaCloudUrl: '', customBaseUrl: '', maskPhiForCloud: true },
      providerStatuses: [],
      signal: new AbortController().signal,
      reportProgress: vi.fn(),
      onAttempt: vi.fn(),
      callAiWithAdrJsonRetry: mockSingleReply(goodReply) as never,
    });

    expect(okRes.parsed?.ok).toBe(true);
    if (!okRes.parsed?.ok) return;
    expect(okRes.parsed.data.opinion).toBe(
      '합성약 A 10mg 허가사항에 발진이 기재되어 있다. 본 환자는 ALT 45 U/L, 문헌에서 ALT 300 U/L로 보고됨(PMID 33333333). 선행 연구에서 SCr 3.5 mg/dL 사례가 보고됨. 가능함으로 평가함.',
    );
    expect(okRes.parsed.data.opinion).not.toMatch(/WHO[-\s]?UMC/i);
    expect(okRes.verification?.violations.filter((v) => v.code === 'V3' && v.severity === 'error')).toEqual([]);
    expect(okRes.verification?.violations.filter((v) => v.code === 'V6' && v.severity === 'error')).toEqual([]);

    const badReply = '```adr-update\n' + JSON.stringify({
      opinion: '문헌에서 ALT 300. 입원 시 ALT 300 U/L로 보고됨.',
      causality: { who: 'Possible (가능함)' },
    }) + '\n```';

    const blockedRes = await callReviewAi({
      working,
      userPrompt: '리뷰해 주세요.',
      reportConfig,
      caseRules: [],
      policy: 'clinical',
      userRefs,
      pathBCases: [],
      evidence,
      confirmedAnswers: [],
      llmConfig: { provider: 'openAiApi', model: 'fixed', ollamaLocalUrl: '', ollamaCloudUrl: '', customBaseUrl: '', maskPhiForCloud: true },
      providerStatuses: [],
      signal: new AbortController().signal,
      reportProgress: vi.fn(),
      onAttempt: vi.fn(),
      callAiWithAdrJsonRetry: mockSingleReply(badReply) as never,
    });

    expect(blockedRes.parsed?.ok).toBe(true);
    if (!blockedRes.parsed?.ok) return;
    expect(blockedRes.parsed.data.opinion).toBe('문헌에서 ALT 300. 입원 시 ALT 300 U/L로 보고됨.');
    expect(blockedRes.verification?.violations.some((v) => v.code === 'V3' && v.severity === 'error')).toBe(true);
  });

  test('장문 longEmrPipeline: Step B 문헌·사용자자료 전용 수치 V3/V6와 도구 명칭 경계가 함께 동작한다', async () => {
    const raw = '2026-12-01 5-FU 500mg 투여. 2026-12-02 구내염 발생. 환자 ALT 45 U/L, SCr 1.0 mg/dL 확인. 중단 후 호전.';
    const doc = indexEmrLocal(raw, 'case_long_integration', { referenceDate: '2026-12-16' });
    const span = doc.spans[0];
    const quote = span.rawExcerpt.trim().slice(0, 10);

    const out = await runLongEmrPipeline({
      rawEmr: raw,
      caseId: 'case_long_integration',
      reportConfig: {
        ...DEFAULT_REPORT_CONFIG,
        customRules: [{ id: 'r_who', text: 'WHO-UMC 명칭은 빼줘', enabled: true }],
      },
      doc,
      fetchEvidence: async () => [{
        drug: '', role: '1순위', status: '실시간 확인됨 ✓',
        sourceLabel: '식약처 허가사항 — 5-FU 주사제', quote: '구내염 발생 가능. 문헌 보고: ALT 300 U/L 사례 있음.', url: '',
      }],
      userRefs: [{
        id: 'u2', name: '사용자 참고', role: '보조 참고 (기준 아님)',
        summary: '선행 연구 SCr 3.5 mg/dL 및 PMID 77777777 참고.',
      }],
      callAi: async (_prompt, meta) => {
        if (meta.stage === 'extract') {
          return JSON.stringify({
            adrRows: [{ term: '구내염', startDate: '2026-12-02', endDate: '', outcome: '회복됨', sae: '비중대', action: '', evidenceSpans: [{ spanId: span.spanId, quote }] }],
            suspectRows: [{ drug: '5-FU 500mg', dose: '500mg', startDate: '2026-12-01', endDate: '', indication: '', action: '투여중지', rechallenge: '모름', evidenceSpans: [{ spanId: span.spanId, quote }] }],
            concomRows: [],
            clinicalReasoning: { onset: '투여 후 구내염' },
            questions: [],
          });
        }
        return JSON.stringify({
          opinion: '5-FU 허가사항에 구내염이 기재되어 있다. 본 환자는 ALT 45 U/L, 문헌에서 ALT 300 U/L로 보고됨(PMID 77777777). 선행 연구에서 SCr 3.5 mg/dL 사례가 보고됨. WHO-UMC 이상반응 평가는 WHO-UMC 가능함으로 판단함.',
          causality: { who: 'Possible (가능함)' },
        });
      },
    });

    expect(out.repairCalls).toBe(0);
    expect(out.aiWho).toBe('Possible (가능함)');
    expect(out.opinion).toBe(
      '5-FU 허가사항에 구내염이 기재되어 있다. 본 환자는 ALT 45 U/L, 문헌에서 ALT 300 U/L로 보고됨(PMID 77777777). 선행 연구에서 SCr 3.5 mg/dL 사례가 보고됨. 이상반응 평가는 가능함으로 판단함.',
    );
    expect(out.opinion).not.toMatch(/WHO[-\s]?UMC/i);
    expect(out.violations.filter((v) => v.severity === 'error')).toEqual([]);
  });

  test('KAERS 재열람 경고: 공식 문헌·현재 사용자 자료 수치와 모호 WHO 표현은 오경고하지 않고 삭제·오귀속 시 경고한다', () => {
    const base = makeCase({
      evidence: [{
        drug: '합성약 A', role: '1순위', status: '실시간 확인됨 ✓',
        sourceLabel: 'PubMed', quote: '문헌 보고: ALT 300 U/L 사례 있음.', url: '',
      }],
      evalSummary: {
        ...createBlankCase().evalSummary,
        who: 'Possible (가능함)',
        pairEvals: [{
          id: 'p1', term: '발진', drug: '합성약 A 10mg', who: 'Possible (가능함)',
          kor: '3점 (Possible)', naranjo: '2점 (Possible)', ctcae: '', sae: '비중대', outcome: '회복됨',
        }],
      },
    });
    const userRefs = [{
      id: 'u_scr', name: '사용자 참고', role: '보조 참고 (기준 아님)' as const,
      summary: '선행 연구 SCr 3.5 mg/dL 보고.',
    }];

    expect(kaersCopyWarnings({
      ...base,
      opinion: '본 환자는 ALT 45 U/L, 문헌에서 ALT 300 U/L로 보고됨. 선행 연구에서 SCr 3.5 mg/dL 사례가 보고됨. WHO-UMC 확실함(Possible)으로 평가함.',
    }, userRefs)).toEqual(['검토의견의 WHO-UMC 등급이 평가표 등급과 다릅니다']);

    expect(kaersCopyWarnings({
      ...base,
      opinion: '본 환자는 ALT 45 U/L, 문헌에서 ALT 300 U/L로 보고됨. 선행 연구에서 SCr 3.5 mg/dL 사례가 보고됨. WHO-UMC Possible로 평가함.',
    }, userRefs)).toEqual([]);

    expect(kaersCopyWarnings({
      ...base,
      opinion: '선행 연구에서 SCr 3.5 mg/dL 사례가 보고됨.',
    }, [])).toEqual(expect.arrayContaining([expect.stringContaining('Cr 3.5mg/dl')]));

    expect(kaersCopyWarnings({
      ...base,
      opinion: '입원 시 SCr 3.5 mg/dL로 보고됨.',
    }, userRefs)).toEqual(expect.arrayContaining([expect.stringContaining('Cr 3.5mg/dl')]));

    const refsSection = buildKaersReportText(base).sections.find((s) => s.title === '참고문헌')?.text ?? '';
    expect(refsSection).not.toContain('SCr 3.5');
    expect(refsSection).not.toContain('사용자 참고');

    expect(kaersCopyWarnings({
      ...base,
      opinion: '입원 시 ALT 300 U/L로 보고됨.',
    })).toEqual(expect.arrayContaining([expect.stringContaining('ALT')]));
  });
});
