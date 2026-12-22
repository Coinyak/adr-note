import { describe, expect, test, vi } from 'vitest';
import { createBlankCase, DEFAULT_REPORT_CONFIG } from '../data/seedCases';
import type { AdrCase, StructuredProposal } from '../types/adr';
import { parseAdrUpdateResponse } from '../domain/adrUpdate';
import { indexEmrLocal } from '../domain/emrIndex/index';
import { verifyNumericFormulationGuard } from '../domain/verification/numericGuard';
import { quarantineStructuredRows } from '../domain/verification/numericQuarantine';
import { runTargetedRepair } from '../workspace/ai/targetedRepair';
import { callReviewAi } from '../workspace/ai/reviewAiCall';
import { runLongEmrPipeline } from '../workspace/ai/longEmrPipeline';
import { applyAllStructuredProposalsGuarded, applyStructuredProposalGuarded } from '../workspace/proposalNumericGuard';

const rawAnc = '2026-12-01 합성약 A 10mg 투여 후 발진. ANC 420/µL 확인. 중단 후 호전.';

function legacyMock(reply: string) {
  return vi.fn(async () => ({
    live: { ok: true as const, data: { reply, providerUsed: 'synthetic', modelUsed: 'fixed', phiMasked: true } },
    parsed: parseAdrUpdateResponse(reply),
  }));
}

function workingCase(rawEmr: string, over: Partial<AdrCase> = {}): AdrCase {
  return {
    ...createBlankCase(),
    id: 'case_numeric_boundary',
    isBlank: false,
    rawEmr,
    detail: '합성 본문',
    ...over,
  };
}

describe('A CodeRabbit 재검토 — 상대 날짜·동등 단위·보류 제안 재적용 경계', () => {
  test('절대 날짜 쌍의 실제 일수와 동의어·주 단위 환산 상대 날짜를 허용하고, 근거 없는 상대 날짜는 오류로 차단한다', () => {
    const absoluteOnly = '2026-03-01 합성약 A 투여 시작. 2026-03-04 발진 발생.';
    const derived = verifyNumericFormulationGuard({
      rawText: absoluteOnly,
      opinion: '투약 3일 후 발진이 발생했다.',
    });
    expect(derived.violations.filter((item) => item.details?.reason === 'relative_date')).toEqual([]);

    // 날짜 쌍은 다른 사건의 기간·반대 방향까지 허용하지 않는다.
    const unrelatedEvent = verifyNumericFormulationGuard({
      rawText: absoluteOnly,
      opinion: '3일 뒤 호전되었다.',
    });
    expect(unrelatedEvent.violations.some((item) =>
      item.details?.reason === 'relative_date' && item.message.includes('3일후'))).toBe(true);
    const reversed = verifyNumericFormulationGuard({
      rawText: absoluteOnly,
      opinion: '3일 전 발진이 발생했다.',
    });
    expect(reversed.violations.some((item) =>
      item.details?.reason === 'relative_date' && item.message.includes('3일전'))).toBe(true);

    const synonym = verifyNumericFormulationGuard({
      rawText: '2026-03-01 투여 시작. 2주 후 재평가. 2026-03-15 재평가 시행.',
      opinion: '시작 14일 후 재평가하였다.',
    });
    expect(synonym.violations.filter((item) => item.details?.reason === 'relative_date')).toEqual([]);

    const unitConverted = verifyNumericFormulationGuard({
      rawText: '2026-03-01 투여 시작. 14일 후 재평가.',
      opinion: '2주 후 재평가하였다.',
    });
    expect(unitConverted.violations.filter((item) => item.details?.reason === 'relative_date')).toEqual([]);

    const ordinal = verifyNumericFormulationGuard({
      rawText: '2026-03-01 투여 시작. 3일째 발진 발생.',
      opinion: '투여 3일 후 발진이 발생하였다.',
    });
    expect(ordinal.violations.filter((item) => item.details?.reason === 'relative_date')).toEqual([]);

    const unanchored = verifyNumericFormulationGuard({
      rawText: absoluteOnly,
      opinion: '5일 후 호전되었다.',
    });
    expect(unanchored.violations.some((item) =>
      item.details?.reason === 'relative_date' && item.message.includes('5일후'))).toBe(true);

    const conflicted = verifyNumericFormulationGuard({
      rawText: '2026-03-01 투여 시작. 3일 후 발진 발생.',
      opinion: '5일 후 호전되었다.',
    });
    expect(conflicted.violations.some((item) =>
      item.details?.reason === 'relative_date' && item.message.includes('5일후'))).toBe(true);
  });

  test('무관한 날짜와 상대 기간을 조합한 파생 날짜·기간은 허용하지 않는다', () => {
    const source = '2026-03-01 투약 시작. 3일 후 발진. 2026-04-01 정기 검사.';
    const wrongDate = verifyNumericFormulationGuard({
      rawText: source,
      opinion: '2026-04-04 발진이 발생했다.',
    });
    expect(wrongDate.violations.some((item) =>
      item.details?.reason === 'date' && item.message.includes('2026-04-04'))).toBe(true);

    const wrongPeriod = verifyNumericFormulationGuard({
      rawText: source,
      opinion: '31일 후 발진이 발생했다.',
    });
    expect(wrongPeriod.violations.some((item) =>
      item.details?.reason === 'relative_date' && item.message.includes('31일후'))).toBe(true);

    const rightDate = verifyNumericFormulationGuard({
      rawText: source,
      opinion: '2026-03-04 발진이 발생했다.',
    });
    expect(rightDate.violations.filter((item) => item.details?.reason === 'date')).toEqual([]);

    const dotted = verifyNumericFormulationGuard({
      rawText: '2026.03.01 약물 A 투여. 2026.03.04 발진 발생.',
      opinion: '약물 A 투여 3일 후 발진이 발생했다.',
    });
    expect(dotted.violations.filter((item) => item.details?.reason === 'relative_date')).toEqual([]);
  });

  test('/µL·/mm³, U/L·IU/L, ug·µg처럼 임상적으로 동등한 표기를 같은 수치로 인정하고 비교자를 단위 뒤에서도 읽는다', () => {
    const source = 'ANC 420/mm³, WBC 3,200/mm3, AST 40 IU/L, 합성약 A 10ug 확인. ANC <500/µL.';
    const equivalent = verifyNumericFormulationGuard({
      rawText: source,
      detail: 'ANC 420/µL, WBC 3200/uL, AST 40 U/L, 합성약 A 10µg 확인. ANC 500/µL 미만.',
    });
    expect(equivalent.violations).toEqual([]);

    const changed = verifyNumericFormulationGuard({
      rawText: source,
      detail: 'ANC 240/µL 확인.',
    });
    expect(changed.violations.some((item) =>
      item.details?.reason === 'contradiction' && item.details?.analyte === 'ANC')).toBe(true);
  });

  test('원문에 제형 표식이 없어도 후보의 제형 표식을 검사한다', () => {
    const source = '합성약 A 10mg 정제를 투여하였다.';
    const invented = verifyNumericFormulationGuard({
      rawText: source,
      detail: '합성약 A 10mg ER을 투여하였다.',
    });
    expect(invented.violations.some((item) => item.details?.reason === 'formulation')).toBe(true);
    const plain = verifyNumericFormulationGuard({ rawText: source, detail: '합성약 A 10mg을 투여하였다.' });
    expect(plain.violations.filter((item) => item.details?.reason === 'formulation')).toEqual([]);

    const creatinine = verifyNumericFormulationGuard({
      rawText: 'SCr 1.2 mg/dL 확인.',
      detail: 'Cr 1.2 mg/dL 확인.',
    });
    expect(creatinine.violations.filter((item) => item.details?.reason === 'formulation')).toEqual([]);
    const crFormulation = verifyNumericFormulationGuard({
      rawText: '합성약 A 10mg 정제.',
      detail: '합성약 A 10mg CR.',
    });
    expect(crFormulation.violations.some((item) => item.details?.reason === 'formulation')).toBe(true);
  });

  test('보류 확인 제안은 일괄 적용에서 제외되고 적용해도 그 사이 편집한 표를 덮어쓰지 않는다', () => {
    const pending: StructuredProposal = {
      id: 'sp_numeric_adr_1_0',
      kind: 'adr',
      label: '수치·함량 보류 확인 (이상반응 표)',
      summary: '발진 · timeNote',
      payload: {
        adrRows: [{
          term: '발진', meddra: '', startDate: '2026-12-01', endDate: '', timeNote: '',
          outcome: '회복됨', sae: '비중대', action: '',
        }],
      },
      applied: false,
      confirmOnly: true,
      warning: '원문과 다른 수치가 있어 보류했습니다.',
    };
    const editedRow = {
      term: '발진', meddra: '', startDate: '2026-12-01', endDate: '', timeNote: 'ANC 420/µL 사용자 확인',
      outcome: '회복됨', sae: '비중대', action: '',
    };
    const prev = workingCase(rawAnc, { adrRows: [editedRow], pendingProposals: [pending] });

    const bulk = applyAllStructuredProposalsGuarded(prev);
    expect(bulk.adrRows[0].timeNote).toBe('ANC 420/µL 사용자 확인');
    expect(bulk.pendingProposals?.[0].applied).toBe(false);

    const confirmed = applyStructuredProposalGuarded(prev, pending);
    expect(confirmed.adrRows[0].timeNote).toBe('ANC 420/µL 사용자 확인');
    expect(confirmed.pendingProposals?.[0].applied).toBe(true);
  });

  test('재적용 경로도 인용 스팬 밖 다른 약물의 용량을 차단한다', () => {
    const raw = '합성약 A 20mg을 2026-12-01부터 투여하였다.\n\n합성약 B 80mg을 2026-12-02에 투여하였다.\n\n2026-12-03 발진이 발생하였다.';
    const doc = indexEmrLocal(raw, 'case_scope');
    const aSpan = doc.spans.find((span) => span.rawExcerpt.includes('합성약 A') && !span.rawExcerpt.includes('합성약 B'));
    expect(aSpan).toBeTruthy();
    if (!aSpan) return;
    const makeProposal = (note: string): StructuredProposal => ({
      id: 'sp_suspect_scope',
      kind: 'suspect',
      label: '의심약 제안',
      summary: '합성약 A',
      payload: {
        suspectRows: [{
          drug: '합성약 A', dose: '1', doseNote: note, startDate: '2026-12-01', endDate: '',
          action: '투여중지', rechallenge: '모름', evidenceSpans: [{ spanId: aSpan.spanId, quote: aSpan.rawExcerpt }],
        }],
      },
      applied: false,
    });
    const badProposal = makeProposal('80mg');
    const bad = applyStructuredProposalGuarded(workingCase(raw, { pendingProposals: [badProposal] }), badProposal);
    expect(bad.suspectRows[0].doseNote).not.toBe('80mg');
    expect(bad.pendingProposals?.find((item) => item.id === 'sp_suspect_scope')?.warning).toBeTruthy();

    const good = applyStructuredProposalGuarded(workingCase(raw), makeProposal('20mg'));
    expect(good.suspectRows[0].doseNote).toBe('20mg');
  });

  test('detail과 revisedDetail이 함께 있으면 변조된 revisedDetail도 V3로 보류한다', async () => {
    const reply = '```adr-update\n' + JSON.stringify({
      adrRows: [],
      detail: '합성약 A 10mg 투여 후 발진이 발생하였다.',
      revisedDetail: '합성약 A 10mg 투여 후 발진이 발생했고 ANC 240/µL로 감소하였다.',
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
    expect(result.parsed.data.detail).toBe('합성약 A 10mg 투여 후 발진이 발생하였다.');
    expect(result.parsed.data.revisedDetail).toBeUndefined();
    expect((result.parsed as { numericHold?: { detail?: string } }).numericHold?.detail).toContain('240');
    expect(result.verification?.violations.some((item) =>
      item.code === 'V3' && item.details?.kind === 'detail' && item.details?.field === 'revisedDetail')).toBe(true);
  });

  test('격리 중 먼저 지운 필드 때문에 같은 행의 다른 위반 필드가 남지 않는다', () => {
    const suspect = quarantineStructuredRows(
      { suspectRows: [{ drug: '합성약 A 20mg', doseNote: '20mg', action: '투여중지' }], adrRows: [], concomRows: [] },
      [
        { code: 'V3', severity: 'error', message: 'drug', details: { kind: 'suspect', rowIndex: 0, rowKey: '합성약 A 20mg', field: 'drug', value: '20mg', reason: 'dosage' } },
        { code: 'V3', severity: 'error', message: 'dose', details: { kind: 'suspect', rowIndex: 0, rowKey: '합성약 A 20mg', field: 'doseNote', value: '20mg', reason: 'dosage' } },
      ],
    );
    expect(suspect.rows.suspectRows?.[0]).toMatchObject({ drug: '', doseNote: '', action: '투여중지' });

    const adr = quarantineStructuredRows(
      { adrRows: [{ term: '발진 240mg', timeNote: 'ANC 240/µL', outcome: '회복됨' }], suspectRows: [], concomRows: [] },
      [
        { code: 'V3', severity: 'error', message: 'term', details: { kind: 'adr', rowIndex: 0, rowKey: '발진 240mg', field: 'term', value: '240mg', reason: 'dosage' } },
        { code: 'V3', severity: 'error', message: 'time', details: { kind: 'adr', rowIndex: 0, rowKey: '발진 240mg', field: 'timeNote', analyte: 'ANC', value: '240/ul', reason: 'contradiction' } },
      ],
    );
    expect(adr.rows.adrRows?.[0]).toMatchObject({ term: '', timeNote: '', outcome: '회복됨' });

    const sameField = quarantineStructuredRows(
      { adrRows: [{ term: '발진', timeNote: 'AST 100 U/L, ALT 200 U/L', outcome: '회복됨' }], suspectRows: [], concomRows: [] },
      [
        { code: 'V3', severity: 'error', message: 'AST', details: { kind: 'adr', rowIndex: 0, rowKey: '발진', field: 'timeNote', analyte: 'AST', value: '100u/l', reason: 'contradiction' } },
        { code: 'V3', severity: 'error', message: 'ALT', details: { kind: 'adr', rowIndex: 0, rowKey: '발진', field: 'timeNote', analyte: 'ALT', value: '200u/l', reason: 'contradiction' } },
      ],
      { adrRows: [{ term: '발진', timeNote: 'AST 100 U/L, ALT 30 U/L', outcome: '회복됨' }] },
    );
    expect(sameField.rows.adrRows?.[0].timeNote).toBe('');
    expect(sameField.quarantined.every((item) => !item.restoredFromPrevious)).toBe(true);
  });

  test('이전 확정값 복원은 이름이 같아도 인용 스팬이 같은 행을 고르고, 구분할 수 없으면 복원하지 않는다', () => {
    const prevRows = [
      { term: '발진', timeNote: 'ANC 420/µL', evidenceSpans: [{ spanId: 'S1' }] },
      { term: '발진', timeNote: 'ANC 240/µL', evidenceSpans: [{ spanId: 'S2' }] },
    ];
    const restored = quarantineStructuredRows(
      { adrRows: [{ term: '발진', timeNote: 'ANC 999/µL', evidenceSpans: [{ spanId: 'S2' }] }], suspectRows: [], concomRows: [] },
      [{
        code: 'V3', severity: 'error', message: 'ANC 999', rowKey: '발진',
        details: { kind: 'adr', rowIndex: 0, rowKey: '발진', field: 'timeNote', analyte: 'ANC', value: '999/ul', reason: 'contradiction', citedSpanIds: ['S2'] },
      }],
      { adrRows: prevRows },
    );
    expect(restored.rows.adrRows?.[0].timeNote).toBe('ANC 240/µL');
    expect(restored.quarantined[0].restoredFromPrevious).toBe(true);

    const ambiguous = quarantineStructuredRows(
      { adrRows: [{ term: '발진', timeNote: 'ANC 999/µL' }], suspectRows: [], concomRows: [] },
      [{
        code: 'V3', severity: 'error', message: 'ANC 999', rowKey: '발진',
        details: { kind: 'adr', rowIndex: 0, rowKey: '발진', field: 'timeNote', analyte: 'ANC', value: '999/ul', reason: 'contradiction' },
      }],
      { adrRows: [
        { term: '발진', timeNote: 'ANC 420/µL' },
        { term: '발진', timeNote: 'ANC 240/µL' },
      ] },
    );
    expect(ambiguous.rows.adrRows?.[0].timeNote).toBe('');
    expect(ambiguous.quarantined[0].restoredFromPrevious).toBe(false);
  });

  test('수리 결과가 행 순서를 바꿔도 기존 오류를 새 오류로 판단하지 않는다', async () => {
    const original = [
      { code: 'V3' as const, severity: 'error' as const, message: 'A ANC 240', details: { kind: 'adr', rowIndex: 0, rowKey: '발진 A', field: 'timeNote', analyte: 'ANC', value: '240/ul', reason: 'contradiction' } },
      { code: 'V3' as const, severity: 'error' as const, message: 'B CK 999', details: { kind: 'adr', rowIndex: 1, rowKey: '발진 B', field: 'timeNote', analyte: 'CK', value: '999/ul', reason: 'contradiction' } },
    ];
    const remaining = [
      { code: 'V3' as const, severity: 'error' as const, message: 'B CK 999', details: { kind: 'adr', rowIndex: 0, rowKey: '발진 B', field: 'timeNote', analyte: 'CK', value: '999/ul', reason: 'contradiction' } },
    ];
    const accepted = await runTargetedRepair({
      input: { stage: 'A', violations: original, rows: { adrRows: [{ term: '발진 A', timeNote: 'ANC 420/µL' }, { term: '발진 B', timeNote: 'CK 999' }] } },
      initial: { rows: ['B', 'A'] },
      repair: async () => ({ rows: ['B', 'A'] }),
      verify: () => remaining,
    });
    expect(accepted.rejectedReason).toBeUndefined();
    expect(accepted.result).toEqual({ rows: ['B', 'A'] });
    expect(accepted.violations).toEqual(remaining);

    const originalA = {
      code: 'V3' as const, severity: 'error' as const, message: 'A ANC 240',
      details: { kind: 'adr', rowIndex: 0, rowKey: '발진', rowSignature: 'rowA', field: 'timeNote', analyte: 'ANC', value: '240/ul', reason: 'contradiction', citedSpanIds: ['S1'] },
    };
    const movedToB = {
      ...originalA,
      message: 'B ANC 240',
      details: { ...originalA.details, rowIndex: 1, rowSignature: 'rowB', citedSpanIds: ['S2'] },
    };
    const moved = await runTargetedRepair({
      input: { stage: 'A', violations: [originalA], rows: { adrRows: [{ term: '발진', timeNote: 'ANC 240/µL', startDate: '2026-12-01' }, { term: '발진', timeNote: 'ANC 420/µL', startDate: '2026-12-02' }] } },
      initial: { rows: ['A'] },
      repair: async () => ({ rows: ['B'] }),
      verify: () => [movedToB],
    });
    expect(moved.rejectedReason).toBe('new_error_introduced');
    expect(moved.result).toEqual({ rows: ['A'] });
  });

  test('장문 의견 단계 V3는 재조회한 접힌 스팬의 검사값을 근거로 인정한다', async () => {
    const longRaw = `${'합성약 A 10mg 투여 후 발진이 발생하였다. 추적 관찰 중.\n'.repeat(120)}ROS: FOLDED_LAB_MARKER WBC 5000/µL 없음\n`;
    const doc = indexEmrLocal(longRaw, 'case_repull_span', { referenceDate: '2026-12-16' });
    const folded = doc.spans.find((span) => span.rawExcerpt.includes('FOLDED_LAB_MARKER'));
    expect(folded).toBeTruthy();
    expect(doc.curation.find((item) => item.spanId === folded?.spanId)?.pool).toBe('folded');
    const activeSpan = doc.spans.find((span) => span.rawExcerpt.includes('발진'))!;
    const quote = activeSpan.rawExcerpt.trim().slice(0, 9);
    const rows = {
      adrRows: [{ term: '발진', startDate: '', endDate: '', outcome: '회복됨', sae: '비중대', action: '', evidenceSpans: [{ spanId: activeSpan.spanId, quote }] }],
      suspectRows: [{ drug: '합성약 A', dose: '1', doseNote: '10mg', freq: '1', interval: '1', startDate: '', endDate: '', indication: '', action: '투여중지', rechallenge: '모름', evidenceSpans: [{ spanId: activeSpan.spanId, quote }] }],
      concomRows: [], clinicalReasoning: {}, questions: [],
    };
    const output = await runLongEmrPipeline({
      rawEmr: longRaw,
      caseId: 'case_repull_span',
      reportConfig: DEFAULT_REPORT_CONFIG,
      doc,
      repullQueries: ['FOLDED_LAB_MARKER'],
      callAi: async (_prompt, meta) => {
        if (meta.stage === 'map') return JSON.stringify({ summary: '합성 청크 요약', suspectedSignals: [] });
        if (meta.stage === 'extract' || meta.stage === 'repair') return JSON.stringify(rows);
        return JSON.stringify({ opinion: '발진 당시 WBC 5000/µL로 확인되어 Possible로 판단합니다.' });
      },
    });
    expect(output.repullHits.some((hit) => hit.span.rawExcerpt.includes('FOLDED_LAB_MARKER'))).toBe(true);
    expect(output.opinion).toContain('WBC 5000/µL');
    expect(output.violations.some((item) => item.code === 'V3' && item.details?.kind === 'opinion')).toBe(false);
  });
});
