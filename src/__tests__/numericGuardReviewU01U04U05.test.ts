import { describe, expect, test, vi } from 'vitest';
import { createBlankCase, DEFAULT_REPORT_CONFIG } from '../data/seedCases';
import type { AdrCase } from '../types/adr';
import { parseAdrUpdateResponse } from '../domain/adrUpdate';
import { verifyNumericFormulationGuard } from '../domain/verification/numericGuard';
import { sanitizeNumericParsedReview } from '../workspace/ai/reviewReplySpans';
import { callReviewAi } from '../workspace/ai/reviewAiCall';
import { applyParsedReview, prepareReviewedCase } from '../workspace/reviewResult';
import {
  applyAllStructuredProposalsGuarded,
  applyStructuredProposalGuarded,
} from '../workspace/proposalNumericGuard';

function workingCase(rawEmr: string, over: Partial<AdrCase> = {}): AdrCase {
  return {
    ...createBlankCase(),
    id: `case_v3_${Math.random().toString(36).slice(2, 8)}`,
    isBlank: false,
    rawEmr,
    detail: rawEmr,
    ...over,
  };
}

function violationsOf(input: Parameters<typeof verifyNumericFormulationGuard>[0]) {
  return verifyNumericFormulationGuard(input).violations.filter((item) => item.severity === 'error');
}

function legacyMock(reply: string) {
  return vi.fn(async () => ({
    live: { ok: true as const, data: { reply, providerUsed: 'synthetic', modelUsed: 'fixed', phiMasked: true } },
    parsed: parseAdrUpdateResponse(reply),
  }));
}

describe('U01 — 같은 문장·인용의 약물별 용량 귀속', () => {
  const source = '합성약 A 20mg과 합성약 B 80mg 복용 후 발진.';

  test('약물별로 근거 있는 용량만 유지하고 문서 전체 숫자로 허용하지 않는다', () => {
    expect(violationsOf({ rawText: source, opinion: '합성약 A 20mg 복용.' })).toEqual([]);
    expect(violationsOf({ rawText: source, opinion: '합성약 B 80mg 복용.' })).toEqual([]);
    expect(violationsOf({ rawText: source, opinion: '합성약 A 20mg과 합성약 B 80mg 복용.' })).toEqual([]);
    for (const opinion of ['합성약 A 80mg 복용.', '합성약 A 90mg 복용.', '합성약 B 20mg 복용.']) {
      expect(violationsOf({ rawText: source, opinion }).some((item) => item.details?.reason === 'dosage'), opinion).toBe(true);
    }
    expect(violationsOf({ rawText: source, detail: '합성약 A 80mg 복용.' }).some((item) => item.details?.reason === 'dosage')).toBe(true);
    expect(violationsOf({ rawText: source, detail: '합성약 A 20mg 복용.' })).toEqual([]);
  });

  test('약 순서 변경·같은 스팬의 짧은/전체 인용·표 행에서도 같은 원칙을 적용한다', () => {
    const reordered = '합성약 B 80mg과 합성약 A 20mg 복용 후 발진.';
    expect(violationsOf({ rawText: reordered, opinion: '합성약 A 20mg 복용.' })).toEqual([]);
    expect(violationsOf({ rawText: reordered, opinion: '합성약 A 80mg 복용.' }).some((item) => item.details?.reason === 'dosage')).toBe(true);

    const shortSpans = [
      { spanId: 'S1', rawExcerpt: '합성약 A 20mg' },
      { spanId: 'S2', rawExcerpt: '합성약 B 80mg' },
    ];
    const fullSpans = [{ spanId: 'S1', rawExcerpt: source }];
    const row = (drug: string, doseNote: string, spanId: string) => ({
      drug, kpicQuery: drug, dose: '1', doseNote, freq: '1', interval: '1',
      startDate: '', endDate: '', indication: '', meddraCode: '', action: '투여중지',
      rechallenge: '모름', lot: '', evidenceSpans: [{ spanId }],
    });
    expect(violationsOf({
      rawText: source,
      spans: shortSpans,
      suspectRows: [row('합성약 A', '20mg', 'S1')],
    }).filter((item) => item.details?.reason === 'dosage')).toEqual([]);
    expect(violationsOf({
      rawText: source,
      spans: shortSpans,
      suspectRows: [row('합성약 A', '80mg', 'S1')],
    }).some((item) => item.details?.reason === 'dosage')).toBe(true);
    expect(violationsOf({
      rawText: source,
      spans: fullSpans,
      suspectRows: [row('합성약 A', '80mg', 'S1'), row('합성약 B', '80mg', 'S1')],
    }).some((item) => item.details?.reason === 'dosage')).toBe(true);
    expect(violationsOf({
      rawText: source,
      spans: fullSpans,
      suspectRows: [row('합성약 A', '20mg', 'S1'), row('합성약 B', '80mg', 'S1')],
    }).filter((item) => item.details?.reason === 'dosage')).toEqual([]);
  });

  test('동명 약물 복수 회차·제형·복합제·병용약 차이를 구별한다', () => {
    const rounds = '합성약 A 20mg 2026-11-01 시작. 합성약 A 40mg 2026-11-10 시작.';
    expect(violationsOf({ rawText: rounds, opinion: '합성약 A 20mg과 합성약 A 40mg 투여.' })).toEqual([]);
    expect(violationsOf({ rawText: rounds, opinion: '합성약 A 60mg 투여.' }).some((item) => item.details?.reason === 'dosage')).toBe(true);

    const compound = '합성약 A/B 50/500mg 복용 후 발진.';
    expect(violationsOf({ rawText: compound, detail: '합성약 A/B 50/500mg 복용.' })).toEqual([]);
    expect(violationsOf({ rawText: compound, detail: '합성약 A/B 50/400mg 복용.' }).some((item) => item.details?.reason?.toString().startsWith('dosage'))).toBe(true);

    expect(violationsOf({ rawText: source, detail: '합성약 A 서방정 20mg 복용.' }).some((item) => item.details?.reason === 'formulation')).toBe(true);
    expect(violationsOf({ rawText: '합성약 A 서방정 20mg 복용 후 발진.', detail: '합성약 A 서방정 20mg 복용.' })).toEqual([]);
  });
});

describe('U04 — A 수치 가드의 관측값·참고 수치·총량·빈도·증상 횟수 구분', () => {
  test('참고 기준과 관측값을 분리하고 정상 의견 유지·참고 기준의 환자 값 저장 차단을 함께 본다', () => {
    const raw = '합성약 A 10mg 투여 후 발진. ANC 420/mm³ 확인.';
    expect(violationsOf({
      rawText: raw,
      opinion: 'ANC <500/µL는 참고 기준이며 ANC 420/µL 확인.',
      detail: 'ANC <500/µL 기준에 해당하지 않으며 ANC 420/µL로 확인되었다.',
    })).toEqual([]);
    expect(violationsOf({
      rawText: raw,
      adrRows: [{ term: '발진', startDate: '', endDate: '', timeNote: 'ANC <500/µL', outcome: '', sae: '비중대' }],
    }).some((item) => item.details?.field === 'timeNote')).toBe(true);
  });

  test('동일 약물·회차 빈도가 명확한 1일 총량만 인정하고 산출 총량을 1회량으로 허용하지 않는다', () => {
    const source = '합성약 A 50mg 1일 2회 복용 후 발진.';
    expect(violationsOf({ rawText: source, opinion: '합성약 A 1일 총용량 100mg으로 요약한다.' })).toEqual([]);
    expect(violationsOf({ rawText: source, opinion: '합성약 A 1회 100mg 투여.' }).some((item) => item.details?.reason === 'dosage')).toBe(true);
    expect(violationsOf({ rawText: source, opinion: '합성약 A 50mg 1회 투여.' })).toEqual([]);

    const vomiting = '합성약 A 50mg 투여. 구토 2회.';
    expect(violationsOf({ rawText: vomiting, opinion: '합성약 A 1일 총용량 100mg으로 요약한다.' }).some((item) => item.details?.reason === 'dosage')).toBe(true);

    const twoDrugs = '합성약 A 50mg 1일 1회, 합성약 B 10mg 1일 2회 복용 후 발진.';
    expect(violationsOf({ rawText: twoDrugs, opinion: '합성약 A 1일 총용량 100mg으로 요약한다.' }).some((item) => item.details?.reason === 'dosage')).toBe(true);
    expect(violationsOf({ rawText: twoDrugs, opinion: '합성약 A 1일 총용량 20mg으로 요약한다.' }).some((item) => item.details?.reason === 'dosage')).toBe(true);
    expect(violationsOf({ rawText: twoDrugs, opinion: '합성약 B 1일 총용량 20mg으로 요약한다.' })).toEqual([]);
    expect(violationsOf({ rawText: twoDrugs, opinion: '합성약 A 1일 총용량 50mg으로 요약한다.' })).toEqual([]);

    const decimal = '약물A 2.5mg bid 복용 후 발진.';
    expect(violationsOf({ rawText: decimal, opinion: '약물A 1일 총용량 5mg으로 요약한다.' })).toEqual([]);

    const sharedFrequency = '약물A 10mg 및 약물B 20mg bid 복용 후 발진.';
    expect(violationsOf({ rawText: sharedFrequency, opinion: '약물A 1일 총용량 20mg으로 요약한다.' }).some((item) => item.details?.reason === 'dosage')).toBe(true);
    expect(violationsOf({ rawText: sharedFrequency, opinion: '약물B 1일 총용량 40mg으로 요약한다.' })).toEqual([]);
  });

  test('숫자만 일치하는 체중·신장은 차단하고 실제 체중·신장 근거가 있으면 유지한다', () => {
    const parsedFor = (raw: string, patient: Record<string, string>) => {
      const reply = '```adr-update\n' + JSON.stringify({ patient, adrRows: [], opinion: '합성 검토의견입니다.' }) + '\n```';
      const parsed = parseAdrUpdateResponse(reply);
      expect(parsed.ok).toBe(true);
      if (!parsed.ok) throw new Error('parse');
      const working = workingCase(raw);
      return applyParsedReview({
        working,
        parsed,
        sourceDetail: working.detail,
        sourceRawEmr: working.rawEmr,
        reportProgress: () => undefined,
      });
    };
    const coincidental = parsedFor('합성약 A 70mg 투여 후 발진. ANC 165 확인.', { weight: '70', height: '165' });
    expect(coincidental.working.meta.some((field) => field.k === '체중' && field.v.trim() === '70')).toBe(false);
    expect(coincidental.working.meta.some((field) => field.v.includes('165'))).toBe(false);
    expect(coincidental.guardrailWarnings.length).toBeGreaterThanOrEqual(2);

    const grounded = parsedFor('합성약 A 70mg 투여 후 발진. 체중 70kg, 신장 165cm.', { weight: '70', height: '165' });
    expect(grounded.working.meta.some((field) => field.k === '체중' && field.v.trim() === '70')).toBe(true);
    expect(grounded.working.meta.some((field) => field.v.trim() === '165')).toBe(true);
    expect(grounded.guardrailWarnings).toEqual([]);

    const bounded = parsedFor('합성약 A 70mg 투여 후 발진. 체중 60kg 미만, 신장 165cm 이상.', { weight: '60', height: '165' });
    expect(bounded.working.meta.some((field) => field.k === '체중' && field.v.trim() === '60')).toBe(false);
    expect(bounded.working.meta.some((field) => field.v.trim() === '165')).toBe(false);
    expect(bounded.guardrailWarnings.length).toBeGreaterThanOrEqual(2);
  });
});

describe('U05 — 보류 이후 정상 본문·후보 보존과 단위·차원·비교기호·제형 구별', () => {
  const raw = '합성약 A 10mg 투여 후 발진. ANC 420/µL 확인.';
  const normal = '합성약 A 10mg 투여 후 발진. ANC 420/µL 확인.';
  const bad = '합성약 A 10mg 투여 후 발진. ANC 240/µL 확인.';

  test('정상 detail과 잘못된 revisedDetail, 반대 경우 모두 안전한 후보만 보존한다', () => {
    const parsedA = parseAdrUpdateResponse('```adr-update\n' + JSON.stringify({ detail: normal, revisedDetail: bad }) + '\n```');
    expect(parsedA.ok).toBe(true);
    if (!parsedA.ok) return;
    const vA = verifyNumericFormulationGuard({ rawText: raw, detail: normal, revisedDetail: bad });
    expect(vA.violations.some((item) => item.details?.kind === 'detail' && item.details?.field === 'revisedDetail')).toBe(true);
    const sA = sanitizeNumericParsedReview(parsedA, vA.violations);
    expect(sA.data.detail).toBe(normal);
    expect(sA.data.revisedDetail).toBeUndefined();
    expect(sA.numericHold?.detail).toContain('240');

    const parsedB = parseAdrUpdateResponse('```adr-update\n' + JSON.stringify({ detail: bad, revisedDetail: normal }) + '\n```');
    expect(parsedB.ok).toBe(true);
    if (!parsedB.ok) return;
    const vB = verifyNumericFormulationGuard({ rawText: raw, detail: bad, revisedDetail: normal });
    const sB = sanitizeNumericParsedReview(parsedB, vB.violations);
    expect(sB.data.revisedDetail).toBe(normal);
    expect(sB.data.detail).toBeUndefined();
    expect(sB.numericHold?.detail).toContain('240');
  });

  test('동등 단위·표기는 허용하고 실제 값·차원·비교기호·제형 변경은 구별한다', () => {
    const source = '합성약 A 500 mg 투여 후 발진. ANC 1,200/uL 확인. ANC <500/uL 기준.';
    expect(violationsOf({
      rawText: source,
      detail: '합성약 A 500mg 투여 후 발진. ANC 1200/µL 확인. ANC 500/uL 미만 기준.',
    })).toEqual([]);
    expect(violationsOf({ rawText: source, detail: '합성약 A 500mL 투여 후 발진.' }).some((item) => item.details?.reason === 'dosage')).toBe(true);
    expect(violationsOf({ rawText: source, detail: 'ANC 500/uL 확인.' }).some((item) => item.details?.reason === 'contradiction')).toBe(true);
    expect(violationsOf({ rawText: '합성약 A 10mg 정제.', detail: '합성약 A 10mg ER.' }).some((item) => item.details?.reason === 'formulation')).toBe(true);
  });

  test('현재 본문의 과거 수치 오류가 정상 AI 상세내용 후보를 삭제하지 않는다', async () => {
    const raw = 'ANC 420/µL 확인. 합성약 A 10mg 투여 후 발진.';
    const working = workingCase(raw, { detail: 'ANC 240/µL 확인. 합성약 A 10mg 투여 후 발진.' });
    const reply = '```adr-update\n' + JSON.stringify({
      detail: 'ANC 420/µL 확인. 합성약 A 10mg 투여 후 발진.',
      opinion: 'ANC 420/µL 확인.',
      causality: { who: 'Possible (가능함)' },
    }) + '\n```';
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
        provider: 'openAiApi', model: 'fixed', ollamaLocalUrl: '', ollamaCloudUrl: '', customBaseUrl: '',
        maskPhiForCloud: true, confirmPhiBeforeSend: false, enabledProviders: [], visibleModels: {}, reasoningEffort: 'auto',
      },
      providerStatuses: [],
      signal: new AbortController().signal,
      reportProgress: () => undefined,
      onAttempt: () => undefined,
      callAiWithAdrJsonRetry: legacyMock(reply) as never,
    });
    expect(result.parsed?.ok).toBe(true);
    if (!result.parsed?.ok) return;
    expect(result.parsed.data.detail).toBe('ANC 420/µL 확인. 합성약 A 10mg 투여 후 발진.');
  });

  test('사용자 확정·결과 수정·행 추가·순서 변경 후 확인·거절·모두 적용·재열기에서 편집이 유지된다', async () => {
    const longRaw = '2026-12-01 ANC 1,200/µL 확인. 합성약 A 10mg 투여 후 발진.';
    const reply = '```adr-update\n' + JSON.stringify({
      adrRows: [{ term: '발진', startDate: '2026-12-01', endDate: '', timeNote: 'ANC 1,700/µL', outcome: '회복됨', sae: '비중대', action: '' }],
      opinion: '발진은 ANC 1,700/µL로 확인되었다.',
      causality: { who: 'Possible (가능함)' },
    }) + '\n```';
    const working = workingCase(longRaw);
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
        provider: 'openAiApi', model: 'fixed', ollamaLocalUrl: '', ollamaCloudUrl: '', customBaseUrl: '',
        maskPhiForCloud: true, confirmPhiBeforeSend: false, enabledProviders: [], visibleModels: {}, reasoningEffort: 'auto',
      },
      providerStatuses: [],
      signal: new AbortController().signal,
      reportProgress: () => undefined,
      onAttempt: () => undefined,
      callAiWithAdrJsonRetry: legacyMock(reply) as never,
    });
    expect(result.parsed?.ok).toBe(true);
    if (!result.parsed?.ok) return;
    const applied = applyParsedReview({
      working,
      parsed: result.parsed,
      sourceDetail: working.detail,
      sourceRawEmr: working.rawEmr,
      reportProgress: () => undefined,
    });
    const prepared = prepareReviewedCase(applied.working, applied.confirmProposals, '2026-12-21T00:00:00.000Z');
    const holdProposal = prepared.pendingProposals?.find((item) => item.id.startsWith('sp_numeric_adr'));
    expect(holdProposal).toBeTruthy();
    if (!holdProposal) return;
    expect(prepared.adrRows[0].timeNote).toBe('');

    const userEdited: AdrCase = {
      ...prepared,
      adrRows: [
        { ...prepared.adrRows[0], timeNote: 'ANC 1,200/µL 사용자 확정', outcome: '회복중' },
        { term: '두통', meddra: '', startDate: '2026-12-02', endDate: '', timeNote: '', outcome: '회복중', sae: '비중대', action: '' },
      ],
    };
    const confirmed = applyStructuredProposalGuarded(userEdited, userEdited.pendingProposals!.find((item) => item.id === holdProposal.id)!);
    expect(confirmed.adrRows[0].timeNote).toBe('ANC 1,200/µL 사용자 확정');
    expect(confirmed.adrRows[0].outcome).toBe('회복중');
    expect(confirmed.adrRows.some((row) => row.term === '두통')).toBe(true);
    expect(confirmed.pendingProposals?.find((item) => item.id === holdProposal.id)?.applied).toBe(true);

    // 거절과 모두 적용, 행 순서 변경, 저장·재열기에서도 사용자 편집이 유지된다.
    const reordered: AdrCase = { ...userEdited, adrRows: [userEdited.adrRows[1], userEdited.adrRows[0]] };
    const rejected = {
      ...reordered,
      pendingProposals: reordered.pendingProposals!.map((item) =>
        item.id === holdProposal.id ? { ...item, rejected: true } : item),
    };
    const bulk = applyAllStructuredProposalsGuarded(rejected);
    expect(bulk.adrRows[1].term).toBe('발진');
    expect(bulk.adrRows[1].timeNote).toBe('ANC 1,200/µL 사용자 확정');
    expect(bulk.adrRows[1].outcome).toBe('회복중');
    expect(bulk.adrRows[0].term).toBe('두통');
    expect(bulk.pendingProposals?.find((item) => item.id === holdProposal.id)?.rejected).toBe(true);

    const bulkConfirm = applyAllStructuredProposalsGuarded(reordered);
    expect(bulkConfirm.adrRows[1].timeNote).toBe('ANC 1,200/µL 사용자 확정');
    expect(bulkConfirm.adrRows[0].term).toBe('두통');
    const reopened = JSON.parse(JSON.stringify(bulkConfirm)) as AdrCase;
    expect(reopened.adrRows[1].timeNote).toBe('ANC 1,200/µL 사용자 확정');
    expect(reopened.adrRows[0].term).toBe('두통');

    // 사용자 편집 뒤 재리뷰가 이전 후보를 다시 제시해도 사용자가 고친 필드·추가한 행·순서를 유지한다.
    const reReply = '```adr-update\n' + JSON.stringify({
      adrRows: [{ term: '발진', startDate: '2026-12-01', endDate: '', timeNote: 'ANC 1,700/µL', outcome: '회복됨', sae: '비중대', action: '' }],
      opinion: '발진은 ANC 1,700/µL로 확인되었다.',
      causality: { who: 'Possible (가능함)' },
    }) + '\n```';
    const rereview = await callReviewAi({
      working: reopened,
      userPrompt: '리뷰해 주세요.',
      reportConfig: DEFAULT_REPORT_CONFIG,
      caseRules: [],
      policy: 'clinical',
      userRefs: [],
      pathBCases: [],
      evidence: [],
      confirmedAnswers: [],
      llmConfig: {
        provider: 'openAiApi', model: 'fixed', ollamaLocalUrl: '', ollamaCloudUrl: '', customBaseUrl: '',
        maskPhiForCloud: true, confirmPhiBeforeSend: false, enabledProviders: [], visibleModels: {}, reasoningEffort: 'auto',
      },
      providerStatuses: [],
      signal: new AbortController().signal,
      reportProgress: () => undefined,
      onAttempt: () => undefined,
      callAiWithAdrJsonRetry: legacyMock(reReply) as never,
    });
    expect(rereview.parsed?.ok).toBe(true);
    if (!rereview.parsed?.ok) return;
    const reapplied = applyParsedReview({
      working: reopened,
      parsed: rereview.parsed,
      sourceDetail: reopened.detail,
      sourceRawEmr: reopened.rawEmr,
      reportProgress: () => undefined,
    });
    const rePrepared = prepareReviewedCase(reapplied.working, reapplied.confirmProposals, '2026-12-21T00:01:00.000Z');
    const keptRow = rePrepared.adrRows.find((row) => row.term === '발진');
    expect(keptRow?.timeNote).toBe('ANC 1,200/µL 사용자 확정');
    expect(keptRow?.outcome).toBe('회복중');
    expect(rePrepared.adrRows.map((row) => row.term)).toEqual(['두통', '발진']);
  });
});
