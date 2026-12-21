import { describe, expect, test, vi } from 'vitest';
import { createBlankCase, DEFAULT_REPORT_CONFIG } from '../data/seedCases';
import type { AdrCase } from '../types/adr';
import { parseAdrUpdateResponse } from '../domain/adrUpdate';
import { indexEmrLocal } from '../domain/emrIndex/index';
import { verifyNumericFormulationGuard } from '../domain/verification/numericGuard';
import { quarantineStructuredRows, quarantinedTextKinds } from '../domain/verification/numericQuarantine';
import { runTargetedRepair } from '../workspace/ai/targetedRepair';
import { callReviewAi } from '../workspace/ai/reviewAiCall';
import { runLongEmrPipeline } from '../workspace/ai/longEmrPipeline';
import { applyAllStructuredProposalsGuarded, applyStructuredProposalGuarded } from '../workspace/proposalNumericGuard';
import { applyClarificationPreview } from '../workspace/clarificationApply';
import { applyParsedReview, prepareReviewedCase } from '../workspace/reviewResult';
import type { StructuredProposal } from '../types/adr';

const rawAnc = '2026-12-01 합성약 A 10mg 투여 후 발진. ANC 420/µL 확인. 중단 후 호전.';

function legacyReply(rows: unknown[]) {
  return '```adr-update\n' + JSON.stringify({ adrRows: rows, patient: {}, causality: { who: 'Possible (가능함)' } }) + '\n```';
}

function legacyMock(reply: string, prompts: string[] = []) {
  return vi.fn(async (opts: { systemPrompt: string }) => {
    prompts.push(opts.systemPrompt);
    return {
      live: { ok: true as const, data: { reply, providerUsed: 'synthetic', modelUsed: 'fixed', phiMasked: true } },
      parsed: parseAdrUpdateResponse(reply),
    };
  });
}

function workingCase(rawEmr: string, over: Partial<AdrCase> = {}): AdrCase {
  return {
    ...createBlankCase(),
    id: 'case_numeric',
    isBlank: false,
    rawEmr,
    detail: '합성 본문',
    ...over,
  };
}

describe('A — V3 수치·함량·날짜 가드와 필드 단위 보류', () => {
  test('단위 공백·천 단위 쉼표는 동등하지만 실제 값·단위·비교기호 차이는 차단한다', () => {
    const source = '합성약 A 500 mg, 합성약 B 1,200mg, 합성복합정 40/5mg. ANC <500/µL, CK 1,200.';
    const equivalent = verifyNumericFormulationGuard({
      rawText: source,
      detail: '합성약 A 500mg, 합성약 B 1200mg, 합성복합정 40/5 mg. ANC <500/uL, CK 1200.',
    });
    expect(equivalent.violations.filter((item) => item.details?.reason === 'dosage' || item.details?.reason === 'contradiction')).toEqual([]);

    const changed = verifyNumericFormulationGuard({
      rawText: source,
      detail: '합성약 A 500g, 합성약 B 1,700mg, 합성복합정 40/5g. ANC ≤500/µL, CK 1,900.',
    });
    const reasons = changed.violations.map((item) => `${item.details?.reason}:${item.message}`).join('\n');
    expect(reasons).toContain('500g');
    expect(reasons).toContain('1700mg');
    expect(reasons).toContain('40/5g');
    expect(reasons).toContain('ANC');
    expect(reasons).toContain('<=500');
    expect(reasons).toContain('1900');
  });

  test('같은 검사라도 근거 스팬·약물·회차가 다르면 다른 값을 허용하지 않는다', () => {
    const spans = [
      { spanId: 'S0001', rawExcerpt: '합성약 A 투여 후 ANC 420/µL 확인.' },
      { spanId: 'S0002', rawExcerpt: '합성약 B 투여 후 ANC 240/µL 확인.' },
    ];
    const rowA = { term: '발진', timeNote: 'ANC 240/µL', evidenceSpans: [{ spanId: 'S0001' }] };
    const rowB = { term: '발진', timeNote: 'ANC 240/µL', evidenceSpans: [{ spanId: 'S0002' }] };
    const result = verifyNumericFormulationGuard({
      rawText: spans.map((span) => span.rawExcerpt).join(' '),
      spans,
      adrRows: [rowA, rowB],
    });
    const v3 = result.violations.filter((item) => item.code === 'V3');
    expect(v3).toHaveLength(1);
    expect(v3[0].details).toMatchObject({
      kind: 'adr', rowIndex: 0, field: 'timeNote', analyte: 'ANC', reason: 'contradiction',
    });
    expect(v3[0].details?.value).toBe('240/ul');

    const missing = verifyNumericFormulationGuard({
      rawText: '합성약 A 투여 후 발진. 검사 수치 없음.',
      spans: [{ spanId: 'S0001', rawExcerpt: '합성약 A 투여 후 발진. 검사 수치 없음.' }],
      adrRows: [{ term: '발진', timeNote: 'ANC 240/µL', evidenceSpans: [{ spanId: 'S0001' }] }],
    });
    expect(missing.violations[0].details).toMatchObject({ reason: 'missing_evidence', analyte: 'ANC', field: 'timeNote' });
  });

  test('전체 JSON과 행을 함께 넘겨도 같은 위반을 중복 집계하지 않는다', () => {
    const rows = [{ term: '발진', timeNote: 'ANC 240/µL' }];
    const result = verifyNumericFormulationGuard({
      rawText: rawAnc,
      spans: [{ spanId: 'S0001', rawExcerpt: rawAnc }],
      outputText: JSON.stringify({ adrRows: rows }),
      adrRows: rows,
    });
    expect(result.violations.filter((item) => item.code === 'V3' && item.details?.analyte === 'ANC')).toHaveLength(1);
  });

  test('상대 날짜는 원문 기준일과 상대 간격 근거가 모두 있을 때만 허용한다', () => {
    const source = '2026-03-01 합성약 A 투여 시작. 3일 후 발진 발생.';
    const allowed = verifyNumericFormulationGuard({ rawText: source, opinion: '2026-03-04 발진이 발생했다.' });
    expect(allowed.violations.filter((item) => item.details?.reason === 'date' || item.details?.reason === 'relative_date')).toEqual([]);
    const unrelatedRelative = verifyNumericFormulationGuard({ rawText: source, opinion: '2026-03-04 발진이 발생했고 3일 후 호전되었다.' });
    expect(unrelatedRelative.violations.some((item) => item.details?.reason === 'relative_date' && item.message.includes('3일후'))).toBe(true);
    const unanchored = verifyNumericFormulationGuard({ rawText: '합성약 A 투여 후 발진. 3일 후 호전.', opinion: '2026-03-04 발진.' });
    expect(unanchored.violations.some((item) => item.details?.reason === 'date')).toBe(true);
    const invented = verifyNumericFormulationGuard({ rawText: source, opinion: '2026-03-05 발진, 5일 후 호전.' });
    expect(invented.violations.some((item) => item.details?.reason === 'date' && item.message.includes('2026-03-05'))).toBe(true);
    expect(invented.violations.some((item) => item.details?.reason === 'relative_date' && item.message.includes('5일후'))).toBe(true);
  });

  test('수리 결과가 총수는 줄거나 같아도 새 사실 오류를 만들면 채택하지 않는다', async () => {
    const original = [{ code: 'V3' as const, severity: 'error' as const, message: 'ANC 240', details: { kind: 'adr', rowIndex: 0, field: 'timeNote', analyte: 'ANC', value: '240', reason: 'contradiction' } }];
    const verifyWith = (value: string) => () => [{
      code: 'V3' as const, severity: 'error' as const, message: `ANC ${value}`,
      details: { kind: 'adr', rowIndex: 0, field: 'timeNote', analyte: 'ANC', value, reason: 'contradiction' },
    }];
    const rejected = await runTargetedRepair({
      input: { stage: 'A', violations: original, rows: { adrRows: [{ term: '발진', timeNote: 'ANC 240' }] } },
      initial: { timeNote: 'ANC 240' },
      repair: async () => ({ timeNote: 'ANC 999' }),
      verify: verifyWith('999') as never,
    });
    expect(rejected.result).toEqual({ timeNote: 'ANC 240' });
    expect(rejected.rejectedReason).toBe('new_error_introduced');

    const twoOriginal = [
      ...original,
      { code: 'V3' as const, severity: 'error' as const, message: 'CK 999', details: { kind: 'adr', rowIndex: 1, field: 'timeNote', analyte: 'CK', value: '999', reason: 'contradiction' } },
    ];
    const fewerButNew = await runTargetedRepair({
      input: { stage: 'A', violations: twoOriginal, rows: { adrRows: [{ term: '발진', timeNote: 'ANC 240' }, { term: '두통', timeNote: 'CK 999' }] } },
      initial: { timeNote: 'ANC 240' },
      repair: async () => ({ timeNote: 'ANC 300' }),
      verify: verifyWith('300') as never,
    });
    expect(fewerButNew.result).toEqual({ timeNote: 'ANC 240' });
    expect(fewerButNew.rejectedReason).toBe('new_error_introduced');

    const accepted = await runTargetedRepair({
      input: { stage: 'A', violations: original, rows: { adrRows: [{ term: '발진', timeNote: 'ANC 240' }] } },
      initial: { timeNote: 'ANC 240' },
      repair: async () => ({ timeNote: 'ANC 420' }),
      verify: (() => []) as never,
    });
    expect(accepted.result).toEqual({ timeNote: 'ANC 420' });
    expect(accepted.violations).toEqual([]);
  });

  test('보류는 위반 필드만 비우거나 기존 확정값으로 되돌리고 정상 행·필드는 보존한다', () => {
    const violations = [{
      code: 'V3' as const,
      severity: 'error' as const,
      message: '발진 timeNote ANC 240 불일치',
      details: { kind: 'adr', rowIndex: 0, field: 'timeNote', analyte: 'ANC', value: '240/ul', reason: 'contradiction' },
    }];
    const rows = {
      adrRows: [
        { term: '발진', timeNote: 'ANC 240/µL', action: '투여중지', outcome: '회복됨' },
        { term: '두통', timeNote: 'ANC 420/µL', action: '처치' },
      ],
      suspectRows: [{ drug: '합성약 A', doseNote: '10mg' }],
      concomRows: [],
    };
    const first = quarantineStructuredRows(rows, violations);
    expect(first.rows.adrRows[0]).toMatchObject({ term: '발진', timeNote: '', action: '투여중지', outcome: '회복됨' });
    expect(first.rows.adrRows[1].timeNote).toBe('ANC 420/µL');
    expect(first.quarantined[0]).toMatchObject({ field: 'timeNote', restoredFromPrevious: false });

    const restored = quarantineStructuredRows(rows, violations, {
      adrRows: [{ term: '발진', timeNote: 'ANC 420/µL 사용자 확정' }],
    });
    expect(restored.rows.adrRows[0].timeNote).toBe('ANC 420/µL 사용자 확정');
    expect(restored.quarantined[0].restoredFromPrevious).toBe(true);
    expect(quarantinedTextKinds([
      { code: 'V3', severity: 'error', message: '검토의견 수치 오류', details: { kind: 'opinion', field: 'opinion' } },
    ]).has('opinion')).toBe(true);
  });

  test('단문 리뷰 경로: 원문 ANC 420을 AI 240으로 바꾼 timeNote가 반영되지 않는다', async () => {
    const reply = legacyReply([
      { term: '발진', startDate: '2026-12-01', endDate: '', timeNote: 'ANC 240/µL', outcome: '회복됨', sae: '비중대', action: '' },
      { term: '두통', startDate: '2026-12-02', endDate: '', timeNote: '', outcome: '회복중', sae: '비중대', action: '' },
    ]);
    const prompts: string[] = [];
    const result = await callReviewAi({
      working: workingCase(rawAnc),
      userPrompt: '리뷰해 주세요.',
      reportConfig: DEFAULT_REPORT_CONFIG,
      caseRules: [],
      policy: 'clinical',
      userRefs: [],
      pathBCases: [],
      evidence: [],
      confirmedAnswers: [],
      llmConfig: { provider: 'openAiApi', model: 'fixed', ollamaLocalUrl: '', ollamaCloudUrl: '', customBaseUrl: '', maskPhiForCloud: true },
      providerStatuses: [],
      signal: new AbortController().signal,
      reportProgress: vi.fn(),
      onAttempt: vi.fn(),
      callAiWithAdrJsonRetry: legacyMock(reply, prompts) as never,
    });
    expect(result.live.ok).toBe(true);
    expect(result.parsed?.ok).toBe(true);
    if (!result.parsed?.ok) return;
    expect(result.parsed.data.adrRows?.[0]).toMatchObject({ term: '발진', timeNote: '', outcome: '회복됨' });
    expect(result.parsed.data.adrRows?.[1]).toMatchObject({ term: '두통', outcome: '회복중' });
    const v3 = result.verification?.violations.filter((item) => item.code === 'V3') ?? [];
    expect(v3.some((item) => item.details?.field === 'timeNote' && item.message.includes('ANC'))).toBe(true);
  });

  test('단문 리뷰 경로: 기존 문서에 사용자가 확정한 timeNote가 있으면 보류 시 그 값을 보존한다', async () => {
    const reply = legacyReply([
      { term: '발진', startDate: '2026-12-01', endDate: '', timeNote: 'ANC 240/µL', outcome: '회복됨', sae: '비중대', action: '' },
    ]);
    const result = await callReviewAi({
      working: workingCase(rawAnc, {
        adrRows: [{
          term: '발진', meddra: '', startDate: '2026-12-01', endDate: '', timeNote: 'ANC 420/µL (사용자 확인)',
          outcome: '회복됨', sae: '비중대', action: '',
        }],
      }),
      userPrompt: '리뷰해 주세요.',
      reportConfig: DEFAULT_REPORT_CONFIG,
      caseRules: [],
      policy: 'clinical',
      userRefs: [],
      pathBCases: [],
      evidence: [],
      confirmedAnswers: [],
      llmConfig: { provider: 'openAiApi', model: 'fixed', ollamaLocalUrl: '', ollamaCloudUrl: '', customBaseUrl: '', maskPhiForCloud: true },
      providerStatuses: [],
      signal: new AbortController().signal,
      reportProgress: vi.fn(),
      onAttempt: vi.fn(),
      callAiWithAdrJsonRetry: legacyMock(reply) as never,
    });
    expect(result.parsed?.ok).toBe(true);
    if (!result.parsed?.ok) return;
    expect(result.parsed.data.adrRows?.[0].timeNote).toBe('ANC 420/µL (사용자 확인)');
  });

  test('장문 분해 경로: 잘못된 timeNote는 파생 계산·Step C 의견·저장 전에 보류된다', async () => {
    const raw = (rawAnc + '\n').repeat(180);
    expect(raw.length).toBeGreaterThan(8000);
    const doc = indexEmrLocal(raw, 'case_long_numeric', { referenceDate: '2026-12-16' });
    const span = doc.spans.find((item) => item.rawExcerpt.includes('ANC 420')) ?? doc.spans[0];
    const quote = span.rawExcerpt.trim().slice(0, 12);
    const prompts: Array<{ stage: string; prompt: string }> = [];
    const stepARows = {
      adrRows: [
        { term: '발진', startDate: '2026-12-01', endDate: '', timeNote: 'ANC 240/µL', outcome: '회복됨', sae: '비중대', action: '', evidenceSpans: [{ spanId: span.spanId, quote }] },
        { term: '두통', startDate: '', endDate: '', timeNote: '', outcome: '회복중', sae: '비중대', action: '', evidenceSpans: [{ spanId: span.spanId, quote }] },
      ],
      suspectRows: [{ drug: '합성약 A 10mg', dose: '1', doseNote: '10mg', startDate: '2026-12-01', endDate: '', action: '투여중지', rechallenge: '모름', evidenceSpans: [{ spanId: span.spanId, quote }] }],
      concomRows: [],
      clinicalReasoning: {},
      questions: [],
    };
    const output = await runLongEmrPipeline({
      rawEmr: raw,
      caseId: 'case_long_numeric',
      reportConfig: DEFAULT_REPORT_CONFIG,
      doc,
      skipLiterature: true,
      callAi: async (prompt, meta) => {
        prompts.push({ stage: meta.stage, prompt });
        if (meta.stage === 'extract') {
          return JSON.stringify(stepARows);
        }
        if (meta.stage === 'repair') {
          // 수리 호출이 남은 오류를 같은 필드에 유지한 채 돌아와도 보류가 적용되어야 한다.
          return JSON.stringify({ ...stepARows, adrRows: stepARows.adrRows });
        }
        return JSON.stringify({ opinion: '발진은 Possible로 판단합니다.', causality: { who: 'Possible (가능함)' } });
      },
      evaluateRules: () => ({ who: 'Possible (가능함)', kor: '4점', naranjo: '4점', ctcae: '미평가' }),
    });
    const opinionPrompt = prompts.find((item) => item.stage === 'opinion')?.prompt ?? '';
    expect(opinionPrompt).not.toContain('ANC 240');
    expect(opinionPrompt).toContain('발진');
    expect(output.rows.adrRows[0].timeNote).not.toContain('240');
    expect(output.rows.adrRows[0].term).toBe('발진');
    expect(output.rows.adrRows[1].term).toBe('두통');
    expect(output.violations.some((item) => item.code === 'V3' && item.details?.field === 'timeNote')).toBe(true);
  });

  test('단문 호출 경로에서 분해 호출이 실패해 대체 경로로 가도 잘못된 timeNote는 보류된다', async () => {
    const raw = (rawAnc + '\n').repeat(180);
    const reply = legacyReply([
      { term: '발진', startDate: '2026-12-01', endDate: '', timeNote: 'ANC 240/µL', outcome: '회복됨', sae: '비중대', action: '' },
    ]);
    const sendChatRequest = vi.fn(async () => ({ ok: false as const, offlinePreview: true as const }));
    const result = await callReviewAi({
      working: workingCase(raw),
      userPrompt: '리뷰해 주세요.',
      reportConfig: DEFAULT_REPORT_CONFIG,
      caseRules: [],
      policy: 'clinical',
      userRefs: [],
      pathBCases: [],
      evidence: [],
      confirmedAnswers: [],
      llmConfig: { provider: 'openAiApi', model: 'fixed', ollamaLocalUrl: '', ollamaCloudUrl: '', customBaseUrl: '', maskPhiForCloud: true },
      providerStatuses: [],
      signal: new AbortController().signal,
      reportProgress: vi.fn(),
      onAttempt: vi.fn(),
      callAiWithAdrJsonRetry: legacyMock(reply) as never,
      sendChatRequest: sendChatRequest as never,
    });
    expect(sendChatRequest).toHaveBeenCalled();
    expect(result.parsed?.ok).toBe(true);
    if (!result.parsed?.ok) return;
    expect(result.parsed.data.adrRows?.[0].timeNote).not.toContain('240');
    expect(result.parsed.data.adrRows?.[0].term).toBe('발진');
  });

  test('낡은 확인 제안·일괄 적용·의견/상세 제안이 잘못된 수치를 다시 들여오지 못한다', () => {
    const prev = workingCase(rawAnc, {
      opinion: '기존 검토의견 ANC 420/µL.',
      adrRows: [{
        term: '발진', meddra: '', startDate: '2026-12-01', endDate: '', timeNote: 'ANC 420/µL (사용자 확인)',
        outcome: '회복됨', sae: '비중대', action: '',
      }],
    });
    const adrProposal: StructuredProposal = {
      id: 'sp_adr_stale',
      kind: 'adr',
      label: '2. 이상반응 표',
      summary: '발진',
      payload: {
        adrRows: [
          { term: '발진', meddra: '', startDate: '2026-12-01', endDate: '', timeNote: 'ANC 240/µL', outcome: '회복됨', sae: '비중대', action: '' },
          { term: '두통', meddra: '', startDate: '', endDate: '', timeNote: '', outcome: '회복중', sae: '비중대', action: '' },
        ],
      },
      applied: false,
    };
    const opinionProposal: StructuredProposal = {
      id: 'sp_opinion_stale',
      kind: 'opinion',
      label: '4. 검토의견 제안',
      summary: '잘못된 의견',
      payload: { opinion: '발진 당시 ANC 240/µL로 감소하였다.' },
      applied: false,
    };
    const pendingPrev: AdrCase = { ...prev, pendingProposals: [adrProposal, opinionProposal] };
    const single = applyStructuredProposalGuarded(pendingPrev, adrProposal);
    expect(single.adrRows[0].timeNote).toBe('ANC 420/µL (사용자 확인)');
    expect(single.adrRows[1].term).toBe('두통');
    expect(single.pendingProposals?.find((item) => item.id === adrProposal.id)).toMatchObject({
      applied: true,
      warning: expect.stringContaining('보류'),
    });
    const all = applyAllStructuredProposalsGuarded(pendingPrev);
    expect(all.adrRows[0].timeNote).toBe('ANC 420/µL (사용자 확인)');
    expect(all.opinion).toBe('기존 검토의견 ANC 420/µL.');
    const blockedOpinion = all.pendingProposals?.find((item) => item.id === opinionProposal.id);
    expect(blockedOpinion?.applied).not.toBe(true);
    expect(blockedOpinion?.warning).toContain('보류');

    const detailProposal: StructuredProposal = {
      id: 'sp_detail_stale',
      kind: 'detail',
      label: '본문 정리 제안',
      summary: '2026-12-31 재검사',
      payload: { revisedDetail: '2026-12-31 재검사 예정.' },
      applied: false,
    };
    const detailBlocked = applyStructuredProposalGuarded({ ...prev, pendingProposals: [detailProposal] }, detailProposal);
    expect(detailBlocked.detail).toBe(prev.detail);
    expect(detailBlocked.pendingProposals?.[0].applied).not.toBe(true);
  });

  test('확인 질문 적용은 timeNote 필드를 지원하고 변경 전 값이 다르면 적용하지 않는다', () => {
    const prev = workingCase(rawAnc, {
      adrRows: [{
        term: '발진', meddra: '', startDate: '2026-12-01', endDate: '', timeNote: 'ANC 240/µL',
        outcome: '회복됨', sae: '비중대', action: '',
      }],
    });
    const applied = applyClarificationPreview(prev, {
      target: 'adr', rowKey: '발진', field: 'timeNote', before: 'ANC 240/µL', after: 'ANC 420/µL',
    });
    expect(applied.adrRows[0].timeNote).toBe('ANC 420/µL');
    const stale = applyClarificationPreview(prev, {
      target: 'adr', rowKey: '발진', field: 'timeNote', before: 'ANC 999/µL', after: 'ANC 420/µL',
    });
    expect(stale.adrRows[0].timeNote).toBe('ANC 240/µL');
  });

  test('천 단위 쉼표·비교기호·단위 표기가 달라도 같은 구조로 보류·복원하고 동등 표기는 보존한다', () => {
    const cases = [
      { source: '2026-12-01 ANC 1,200/µL 확인.', value: 'ANC 1,700/µL' },
      { source: '2026-12-01 ANC 240/µL 확인.', value: 'ANC ≤240/µL' },
      { source: '2026-12-01 ALT 180 U/L 확인.', value: 'ALT 2,200 U/L' },
      { source: '2026-12-01 합성약 A 1,200 µg 확인.', value: '합성약 A 2,200 µg' },
    ];
    for (const item of cases) {
      const rows = { adrRows: [{ term: '발진', timeNote: item.value, outcome: '회복중' }], suspectRows: [], concomRows: [] };
      const result = verifyNumericFormulationGuard({ rawText: item.source, adrRows: rows.adrRows });
      expect(result.violations.length, item.value).toBeGreaterThan(0);
      const held = quarantineStructuredRows(rows, result.violations);
      expect(held.quarantined.length, item.value).toBeGreaterThan(0);
      expect(held.rows.adrRows[0], item.value).toMatchObject({ timeNote: '', outcome: '회복중' });
    }

    const equivalent = verifyNumericFormulationGuard({
      rawText: '2026-12-01 합성약 A 1,200 µg, ANC 1,200/µL 확인.',
      adrRows: [{ term: '발진', timeNote: '합성약 A 1200 mcg, ANC 1200/uL' }],
    });
    expect(equivalent.violations).toEqual([]);

    const rows = { adrRows: [{ term: '발진', timeNote: 'ANC 1,700/µL' }], suspectRows: [], concomRows: [] };
    const violation = verifyNumericFormulationGuard({ rawText: 'ANC 1,200/µL 확인.', adrRows: rows.adrRows });
    const restored = quarantineStructuredRows(rows, violation.violations, {
      adrRows: [{ term: '발진', timeNote: 'ANC 1,200/µL (사용자 확인)' }],
    });
    expect(restored.rows.adrRows[0].timeNote).toBe('ANC 1,200/µL (사용자 확인)');
    const notRestored = quarantineStructuredRows(rows, violation.violations, {
      adrRows: [{ term: '발진', timeNote: 'ANC 1,700/µL (이전)' }],
    });
    expect(notRestored.rows.adrRows[0].timeNote).toBe('');
  });

  test('행이 인용한 스팬 밖의 다른 약물·다른 인용 용량은 허용하지 않는다', () => {
    const spans = [
      { spanId: 'S1', rawExcerpt: '합성약 A 20mg 투여 후 발진.' },
      { spanId: 'S2', rawExcerpt: '합성약 B 80mg 투여 후 두통.' },
    ];
    const rawText = spans.map((span) => span.rawExcerpt).join(' ');
    const badA = { term: '발진', timeNote: '합성약 A 80mg', evidenceSpans: [{ spanId: 'S1' }] };
    const goodA = { term: '발진', timeNote: '합성약 A 20mg', evidenceSpans: [{ spanId: 'S1' }] };
    const wrongCitation = { term: '두통', timeNote: '합성약 B 80mg', evidenceSpans: [{ spanId: 'S1' }] };
    const result = verifyNumericFormulationGuard({
      rawText, spans, adrRows: [badA, goodA, wrongCitation],
    });
    const dosageViolations = result.violations.filter((item) => item.details?.reason === 'dosage');
    expect(dosageViolations).toHaveLength(2);
    expect(dosageViolations[0].details).toMatchObject({
      kind: 'adr', rowIndex: 0, field: 'timeNote', value: '80mg', reason: 'dosage',
    });
    expect(dosageViolations.some((item) => item.details?.rowIndex === 1)).toBe(false);
    expect(dosageViolations.some((item) => item.details?.rowIndex === 2)).toBe(true);

    const held = quarantineStructuredRows(
      { adrRows: [badA, goodA, wrongCitation], suspectRows: [], concomRows: [] },
      result.violations,
    );
    expect(held.rows.adrRows[0].timeNote).toBe('');
    expect(held.rows.adrRows[1].timeNote).toBe('합성약 A 20mg');
    expect(held.rows.adrRows[2].timeNote).toBe('');

    const suspectBad = verifyNumericFormulationGuard({
      rawText, spans,
      suspectRows: [{ drug: '합성약 A', doseNote: '80mg', evidenceSpans: [{ spanId: 'S1' }] }] as never,
    });
    expect(suspectBad.violations.some((item) =>
      item.details?.kind === 'suspect' && item.details?.field === 'doseNote'
      && item.details?.value === '80mg' && item.details?.reason === 'dosage')).toBe(true);

    const normal = verifyNumericFormulationGuard({
      rawText, spans,
      adrRows: [goodA, { term: '두통', timeNote: '합성약 B 80mg', evidenceSpans: [{ spanId: 'S2' }] }],
    });
    expect(normal.violations).toEqual([]);
  });

  test('동일 명칭의 중복 행과 순서 변경 뒤에도 위반 필드만 보류한다', () => {
    const spans = [
      { spanId: 'S1', rawExcerpt: '합성약 A 20mg 투여 후 발진. ANC 420/µL.' },
      { spanId: 'S2', rawExcerpt: '합성약 A 20mg 재투여 후 발진. ANC 240/µL.' },
    ];
    const rawText = spans.map((span) => span.rawExcerpt).join(' ');
    const rows = [
      { term: '발진', timeNote: 'ANC 240/µL', evidenceSpans: [{ spanId: 'S1' }] },
      { term: '발진', timeNote: 'ANC 240/µL', evidenceSpans: [{ spanId: 'S2' }] },
    ];
    const result = verifyNumericFormulationGuard({ rawText, spans, adrRows: rows });
    const violations = result.violations.filter((item) => item.details?.kind === 'adr');
    expect(violations).toHaveLength(1);
    expect(violations[0].details).toMatchObject({
      rowIndex: 0, rowKey: '발진', field: 'timeNote', analyte: 'ANC', reason: 'contradiction',
    });
    const reordered = [rows[1], rows[0]];
    const held = quarantineStructuredRows(
      { adrRows: reordered, suspectRows: [], concomRows: [] },
      violations,
    );
    expect(held.rows.adrRows[1].timeNote).toBe('');
    expect(held.rows.adrRows[0].timeNote).toBe('ANC 240/µL');

    const mixed = [
      { term: '발진', timeNote: 'ANC 240/µL', evidenceSpans: [{ spanId: 'S1' }] },
      { term: '발진', timeNote: 'ANC 420/µL', evidenceSpans: [{ spanId: 'S1' }] },
    ];
    const result2 = verifyNumericFormulationGuard({ rawText, spans, adrRows: mixed });
    const held2 = quarantineStructuredRows(
      { adrRows: mixed, suspectRows: [], concomRows: [] },
      result2.violations.filter((item) => item.details?.kind === 'adr'),
    );
    expect(held2.rows.adrRows[0].timeNote).toBe('');
    expect(held2.rows.adrRows[1].timeNote).toBe('ANC 420/µL');
  });

  test('단문 리뷰와 분해 실패 대체 경로에서 AI 후보 상세내용의 잘못된 수치를 검증·보류한다', async () => {
    const reply = '```adr-update\n' + JSON.stringify({
      adrRows: [{ term: '발진', startDate: '2026-12-01', endDate: '', timeNote: 'ANC 420/µL', outcome: '회복됨', sae: '비중대', action: '' }],
      detail: '합성약 A 투여 후 발진. ANC 240/µL 확인.',
      opinion: '합성약 A 투여 후 발진은 Possible로 판단합니다.',
      patient: {},
      causality: { who: 'Possible (가능함)' },
    }) + '\n```';
    const result = await callReviewAi({
      working: workingCase(rawAnc),
      userPrompt: '리뷰해 주세요.',
      reportConfig: DEFAULT_REPORT_CONFIG,
      caseRules: [],
      policy: 'clinical',
      userRefs: [],
      pathBCases: [],
      evidence: [],
      confirmedAnswers: [],
      llmConfig: { provider: 'openAiApi', model: 'fixed', ollamaLocalUrl: '', ollamaCloudUrl: '', customBaseUrl: '', maskPhiForCloud: true },
      providerStatuses: [],
      signal: new AbortController().signal,
      reportProgress: vi.fn(),
      onAttempt: vi.fn(),
      callAiWithAdrJsonRetry: legacyMock(reply) as never,
    });
    expect(result.parsed?.ok).toBe(true);
    if (!result.parsed?.ok) return;
    expect(result.parsed.data.detail).toBeUndefined();
    expect(result.parsed.data.adrRows?.[0].timeNote).toBe('ANC 420/µL');
    expect(result.verification?.violations.some((item) =>
      item.code === 'V3' && item.details?.kind === 'detail')).toBe(true);

    const longRaw = (rawAnc + '\n').repeat(180);
    const sendChatRequest = vi.fn(async () => ({ ok: false as const, offlinePreview: true as const }));
    const fallback = await callReviewAi({
      working: workingCase(longRaw),
      userPrompt: '리뷰해 주세요.',
      reportConfig: DEFAULT_REPORT_CONFIG,
      caseRules: [],
      policy: 'clinical',
      userRefs: [],
      pathBCases: [],
      evidence: [],
      confirmedAnswers: [],
      llmConfig: { provider: 'openAiApi', model: 'fixed', ollamaLocalUrl: '', ollamaCloudUrl: '', customBaseUrl: '', maskPhiForCloud: true },
      providerStatuses: [],
      signal: new AbortController().signal,
      reportProgress: vi.fn(),
      onAttempt: vi.fn(),
      callAiWithAdrJsonRetry: legacyMock(reply) as never,
      sendChatRequest: sendChatRequest as never,
    });
    expect(sendChatRequest).toHaveBeenCalled();
    expect(fallback.parsed?.ok).toBe(true);
    if (!fallback.parsed?.ok) return;
    expect(fallback.parsed.data.detail).toBeUndefined();
    expect(fallback.parsed.data.adrRows?.[0].timeNote).toBe('ANC 420/µL');
    expect(fallback.verification?.violations.some((item) =>
      item.code === 'V3' && item.details?.kind === 'detail')).toBe(true);

    // revisedDetail 후보도 같은 V3 검증을 거쳐 보류하고 확인 제안·거절·재열기를 지원한다.
    const revisedReply = '```adr-update\n' + JSON.stringify({
      adrRows: [{ term: '발진', startDate: '2026-12-01', endDate: '', timeNote: 'ANC 240/µL', outcome: '회복됨', sae: '비중대', action: '' }],
      revisedDetail: '합성약 A 투여 후 발진. ANC 240/µL 확인.',
      patient: {},
      causality: { who: 'Possible (가능함)' },
    }) + '\n```';
    const revised = await callReviewAi({
      working: workingCase(rawAnc),
      userPrompt: '리뷰해 주세요.',
      reportConfig: DEFAULT_REPORT_CONFIG,
      caseRules: [],
      policy: 'clinical',
      userRefs: [],
      pathBCases: [],
      evidence: [],
      confirmedAnswers: [],
      llmConfig: { provider: 'openAiApi', model: 'fixed', ollamaLocalUrl: '', ollamaCloudUrl: '', customBaseUrl: '', maskPhiForCloud: true },
      providerStatuses: [],
      signal: new AbortController().signal,
      reportProgress: vi.fn(),
      onAttempt: vi.fn(),
      callAiWithAdrJsonRetry: legacyMock(revisedReply) as never,
    });
    expect(revised.parsed?.ok).toBe(true);
    if (!revised.parsed?.ok) return;
    expect(revised.parsed.data.revisedDetail).toBeUndefined();
    expect(revised.parsed.data.adrRows?.[0].timeNote).toBe('');
    expect(revised.verification?.violations.some((item) =>
      item.code === 'V3' && item.details?.kind === 'detail')).toBe(true);
    const fallbackApplied = applyParsedReview({
      working: workingCase(longRaw),
      parsed: fallback.parsed,
      sourceDetail: '합성 본문',
      sourceRawEmr: longRaw,
      reportProgress: vi.fn(),
    });
    expect(fallbackApplied.confirmProposals.length).toBeGreaterThan(0);
    const fallbackPrepared = prepareReviewedCase(fallbackApplied.working, fallbackApplied.confirmProposals, '2026-12-21T00:00:00.000Z');
    const heldProposal = fallbackPrepared.pendingProposals?.find((item) =>
      item.kind === 'detail' && item.label.includes('수치·날짜 보류 확인'));
    expect(heldProposal).toBeTruthy();
    const rejected = {
      ...fallbackPrepared,
      pendingProposals: (fallbackPrepared.pendingProposals || []).map((item) =>
        item.id === heldProposal?.id ? { ...item, rejected: true } : item),
    };
    const reopened = JSON.parse(JSON.stringify(rejected)) as AdrCase;
    expect(reopened.adrRows[0].timeNote).toBe('ANC 420/µL');
    expect(reopened.detail).not.toContain('ANC 240');
    expect(reopened.adrRows[0].outcome).toBe('회복됨');
    expect(reopened.pendingProposals?.find((item) => item.id === heldProposal?.id)?.rejected).toBe(true);
  });

  test('보류된 필드·텍스트는 비어 있어도 확인 제안이 남아 개별 적용·거절할 수 있고 재유입되지 않는다', async () => {
    const reply = '```adr-update\n' + JSON.stringify({
      adrRows: [{ term: '발진', startDate: '2026-12-01', endDate: '', timeNote: 'ANC 240/µL', outcome: '회복됨', sae: '비중대', action: '' }],
      detail: '합성약 A 투여 후 발진. ANC 240/µL 확인.',
      opinion: '발진 당시 ANC 240/µL로 감소하였다.',
      patient: {},
      causality: { who: 'Possible (가능함)' },
    }) + '\n```';
    const working = workingCase(rawAnc);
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
      llmConfig: { provider: 'openAiApi', model: 'fixed', ollamaLocalUrl: '', ollamaCloudUrl: '', customBaseUrl: '', maskPhiForCloud: true },
      providerStatuses: [],
      signal: new AbortController().signal,
      reportProgress: vi.fn(),
      onAttempt: vi.fn(),
      callAiWithAdrJsonRetry: legacyMock(reply) as never,
    });
    expect(result.parsed?.ok).toBe(true);
    if (!result.parsed?.ok) return;
    const applied = applyParsedReview({
      working,
      parsed: result.parsed,
      sourceDetail: working.detail,
      sourceRawEmr: working.rawEmr,
      reportProgress: vi.fn(),
    });
    expect(applied.confirmProposals.length).toBeGreaterThan(0);
    const prepared = prepareReviewedCase(applied.working, applied.confirmProposals, '2026-12-21T00:00:00.000Z');
    expect(prepared.pendingProposals?.length ?? 0).toBeGreaterThan(0);
    expect(prepared.adrRows[0].timeNote).toBe('');
    expect(prepared.detail).not.toContain('ANC 240');
    expect(prepared.opinion).not.toContain('ANC 240');

    const detailProposal = prepared.pendingProposals?.find((item) => item.kind === 'detail' && item.id.startsWith('sp_numeric_detail'));
    expect(detailProposal).toBeTruthy();
    const opinionProposal = prepared.pendingProposals?.find((item) => item.kind === 'opinion' && item.id.startsWith('sp_numeric_opinion'));
    expect(opinionProposal).toBeTruthy();
    if (detailProposal) {
      const blockedDetail = applyStructuredProposalGuarded(prepared, detailProposal);
      expect(blockedDetail.detail).not.toContain('ANC 240');
      expect(blockedDetail.pendingProposals?.find((item) => item.id === detailProposal.id)?.applied).not.toBe(true);
    }
    if (opinionProposal) {
      const blockedOpinion = applyStructuredProposalGuarded(prepared, opinionProposal);
      expect(blockedOpinion.opinion).not.toContain('ANC 240');
      expect(blockedOpinion.pendingProposals?.find((item) => item.id === opinionProposal.id)?.applied).not.toBe(true);
    }
    const rejected = {
      ...prepared,
      pendingProposals: (prepared.pendingProposals || []).map((item) =>
        item.id === detailProposal?.id ? { ...item, rejected: true } : item),
    };
    expect(rejected.pendingProposals?.find((item) => item.id === detailProposal?.id)?.rejected).toBe(true);
    const reopened = JSON.parse(JSON.stringify(prepared)) as AdrCase;
    expect(reopened.adrRows[0].timeNote).toBe('');
    expect(reopened.detail).not.toContain('ANC 240');
    expect(reopened.opinion).not.toContain('ANC 240');
  });

  test('8,000자 단문과 8,001자 장문 분해 경로의 경계에서 V3 보류가 유지된다', async () => {
    const makeRaw = (length: number) => '가'.repeat(Math.max(0, length - rawAnc.length)) + rawAnc;
    const raw8000 = makeRaw(8000);
    const raw8001 = makeRaw(8001);
    expect(raw8000).toHaveLength(8000);
    expect(raw8001).toHaveLength(8001);

    const reply = legacyReply([
      { term: '발진', startDate: '2026-12-01', endDate: '', timeNote: 'ANC 240/µL', outcome: '회복됨', sae: '비중대', action: '' },
    ]);
    const single = await callReviewAi({
      working: workingCase(raw8000),
      userPrompt: '리뷰해 주세요.',
      reportConfig: DEFAULT_REPORT_CONFIG,
      caseRules: [],
      policy: 'clinical',
      userRefs: [],
      pathBCases: [],
      evidence: [],
      confirmedAnswers: [],
      llmConfig: { provider: 'openAiApi', model: 'fixed', ollamaLocalUrl: '', ollamaCloudUrl: '', customBaseUrl: '', maskPhiForCloud: true },
      providerStatuses: [],
      signal: new AbortController().signal,
      reportProgress: vi.fn(),
      onAttempt: vi.fn(),
      callAiWithAdrJsonRetry: legacyMock(reply) as never,
    });
    expect(single.parsed?.ok).toBe(true);
    if (!single.parsed?.ok) return;
    expect(single.parsed.data.adrRows?.[0].timeNote).toBe('');
    expect(single.verification?.violations.some((item) =>
      item.code === 'V3' && item.details?.field === 'timeNote')).toBe(true);
    const singleApplied = applyParsedReview({
      working: workingCase(raw8000),
      parsed: single.parsed,
      sourceDetail: '합성 본문',
      sourceRawEmr: raw8000,
      reportProgress: vi.fn(),
    });
    expect(singleApplied.confirmProposals.length).toBeGreaterThan(0);

    const doc = indexEmrLocal(raw8001, 'case_long_8001', { referenceDate: '2026-12-16' });
    const span = doc.spans.find((item) => item.rawExcerpt.includes('ANC 420')) ?? doc.spans[doc.spans.length - 1];
    const quote = span.rawExcerpt.trim().slice(0, 12);
    const stepARows = {
      adrRows: [{
        term: '발진', startDate: '2026-12-01', endDate: '', timeNote: 'ANC 420/µL', outcome: '회복됨',
        sae: '비중대', action: '', evidenceSpans: [{ spanId: span.spanId, quote }],
      }],
      suspectRows: [{
        drug: '합성약 A 10mg', dose: '1', doseNote: '10mg', startDate: '2026-12-01', endDate: '',
        action: '투여중지', rechallenge: '모름', evidenceSpans: [{ spanId: span.spanId, quote }],
      }],
      concomRows: [],
      clinicalReasoning: {},
      questions: [],
    };
    const output = await runLongEmrPipeline({
      rawEmr: raw8001,
      caseId: 'case_long_8001',
      reportConfig: DEFAULT_REPORT_CONFIG,
      doc,
      skipLiterature: true,
      callAi: async (_prompt, meta) => {
        if (meta.stage === 'extract') return JSON.stringify(stepARows);
        if (meta.stage === 'repair') return JSON.stringify(stepARows);
        if (meta.stage === 'opinion') {
          return JSON.stringify({
            opinion: '발진은 Possible로 판단합니다.',
            detail: '합성약 A 투여 후 발진. ANC 240/µL 확인.',
            causality: { who: 'Possible (가능함)' },
          });
        }
        return JSON.stringify({ chunks: [] });
      },
      evaluateRules: () => ({ who: 'Possible (가능함)', kor: '4점', naranjo: '4점', ctcae: '미평가' }),
    });
    expect(output.rows.adrRows[0].timeNote).toBe('ANC 420/µL');
    expect(output.detail || '').not.toContain('ANC 240');
    expect(output.violations.some((item) =>
      item.code === 'V3' && item.details?.kind === 'detail')).toBe(true);
    expect(output.numericHold?.detail).toBeTruthy();
    const parsed = await import('../workspace/ai/reviewReplySpans').then((mod) => mod.buildParsedReview(output));
    expect(parsed?.ok).toBe(true);
    if (!parsed?.ok) return;
    const applied = applyParsedReview({
      working: workingCase(raw8001),
      parsed,
      sourceDetail: '합성 본문',
      sourceRawEmr: raw8001,
      reportProgress: vi.fn(),
    });
    expect(applied.confirmProposals.some((proposal) => proposal.kind === 'detail')).toBe(true);
    expect(applied.confirmProposals.length).toBeGreaterThan(0);
  });
});
