import { describe, expect, test } from 'vitest';
import { createBlankCase, DEFAULT_REPORT_CONFIG } from '../data/seedCases';
import type { AdrCase, LlmConfig } from '../types/adr';
import { parseAdrUpdateResponse } from '../domain/adrUpdate';
import { callReviewAi } from '../workspace/ai/reviewAiCall';
import { applyParsedReview } from '../workspace/reviewResult';

const cloudConfig: LlmConfig = {
  provider: 'openAiApi', model: '', ollamaLocalUrl: 'http://127.0.0.1:11434',
  ollamaCloudUrl: 'https://ollama.com', customBaseUrl: '', maskPhiForCloud: false,
  confirmPhiBeforeSend: false, enabledProviders: [], visibleModels: {}, reasoningEffort: 'auto',
};

function caseWith(rawEmr: string, drugs: string[] = ['합성약 A']): AdrCase {
  return {
    ...createBlankCase(),
    id: `case_v04_${Math.random().toString(36).slice(2, 8)}`,
    isBlank: false,
    dateSort: '2026-12-21',
    rawEmr,
    detail: rawEmr,
    suspectRows: drugs.map((drug) => ({
      drug, kpicQuery: drug, dose: '1', doseNote: '', freq: '1', interval: '1',
      startDate: '', endDate: '', indication: '합성 적응증', meddraCode: '',
      action: '투여중지', rechallenge: '모름', lot: '',
    })),
    adrRows: [{
      term: '발진', meddra: '', startDate: '', endDate: '', timeNote: '',
      outcome: '회복됨', sae: '비중대', action: '',
    }],
  };
}

async function runReviewPath(working: AdrCase, replyData: Record<string, unknown>) {
  const reply = '```adr-update\n' + JSON.stringify(replyData) + '\n```';
  const rawParsed = parseAdrUpdateResponse(reply);
  expect(rawParsed.ok).toBe(true);
  if (!rawParsed.ok) throw new Error('parse failed');
  const parsed: Extract<ReturnType<typeof parseAdrUpdateResponse>, { ok: true }> = rawParsed;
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
    llmConfig: cloudConfig,
    providerStatuses: [],
    signal: new AbortController().signal,
    reportProgress: () => undefined,
    onAttempt: () => undefined,
    callAiWithAdrJsonRetry: async () => ({
      live: { ok: true, data: { reply, providerUsed: 'synthetic', phiMasked: false } },
      parsed,
    }),
  });
  expect(result.parsed?.ok).toBe(true);
  if (!result.parsed?.ok) throw new Error('verification result missing');
  const applied = applyParsedReview({
    working,
    parsed: result.parsed,
    sourceDetail: working.detail,
    sourceRawEmr: working.rawEmr,
    reportProgress: () => undefined,
    reportConfig: DEFAULT_REPORT_CONFIG,
    caseRules: [],
  });
  return { result, applied };
}

describe('U04 — B 단독 리뷰 전체 경로의 사실 가드·V3 판정 일치', () => {
  test('참고 기준과 관측값을 분리하고 근거 있는 정상 의견을 유지하며 참고 기준을 환자 값으로 저장하지 않는다', async () => {
    const working = caseWith('합성약 A 10mg 투여 후 발진. ANC 420/mm³ 확인.');
    const { result, applied } = await runReviewPath(working, {
      adrRows: [{ term: '발진', timeNote: 'ANC <500/µL', evidenceSpans: [], spanIds: [] }],
      opinion: 'ANC <500/µL는 참고 기준이며 ANC 420/µL 확인.',
      detail: 'ANC 420/µL 확인. ANC <500/µL는 참고 기준이다.',
    });
    expect((result.verification?.violations ?? [])
      .filter((item) => item.code === 'V3' && /검토의견|상세내용/.test(item.message))).toEqual([]);
    expect(applied.working.opinion).toContain('ANC 420/µL 확인');
    expect(applied.working.adrRows[0].timeNote).not.toContain('<500');
  });

  test('동일 약물·회차 빈도가 명확한 1일 총량은 유지하고 증상 횟수·다른 약 빈도·1회량 오용은 차단한다', async () => {
    const valid = await runReviewPath(caseWith('합성약 A 50mg 1일 2회 복용 후 발진.'), {
      opinion: '합성약 A 1일 총용량 100mg으로 요약한다.',
    });
    expect((valid.result.verification?.violations ?? []).filter((item) => item.code === 'V3')).toEqual([]);
    expect(valid.applied.working.opinion).toContain('100mg');

    const vomiting = await runReviewPath(caseWith('합성약 A 50mg 투여. 구토 2회.'), {
      opinion: '합성약 A 1일 총용량 100mg으로 요약한다.',
    });
    expect(vomiting.applied.working.opinion).not.toContain('100mg');

    const otherDrug = await runReviewPath(caseWith('합성약 A 50mg 1일 1회, 합성약 B 10mg 1일 2회 복용 후 발진.', ['합성약 A', '합성약 B']), {
      opinion: '합성약 A 1일 총용량 100mg으로 요약한다.',
    });
    expect(otherDrug.applied.working.opinion).not.toContain('100mg');

    const singleDose = await runReviewPath(caseWith('합성약 A 50mg 1일 2회 복용 후 발진.'), {
      opinion: '합성약 A 1회 100mg 투여.',
    });
    expect(singleDose.applied.working.opinion).not.toContain('100mg');
  });

  test('숫자만 일치하는 체중·신장은 차단하고 실제 체중·신장 근거가 있으면 유지한다', async () => {
    const coincidental = await runReviewPath(caseWith('합성약 A 70mg 투여 후 발진. ANC 165 확인.'), {
      patient: { weight: '70', height: '165' },
    });
    expect(coincidental.applied.working.meta.some((field) => field.k === '체중' && field.v.trim() === '70')).toBe(false);
    expect(coincidental.applied.working.meta.some((field) => field.v.includes('165'))).toBe(false);
    expect(coincidental.applied.guardrailWarnings.length).toBeGreaterThanOrEqual(2);

    const grounded = await runReviewPath(caseWith('합성약 A 70mg 투여 후 발진. 체중 70kg, 신장 165cm.'), {
      patient: { weight: '70', height: '165' },
    });
    expect(grounded.applied.working.meta.some((field) => field.v === '70')).toBe(true);
    expect(grounded.applied.working.meta.some((field) => field.v === '165')).toBe(true);
    expect(grounded.applied.guardrailWarnings).toEqual([]);
  });
});
