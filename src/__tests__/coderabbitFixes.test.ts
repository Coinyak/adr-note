import { describe, expect, test, vi } from 'vitest';
import { createBlankCase, DEFAULT_REPORT_CONFIG } from '../data/seedCases';
import { parseAdrUpdateResponse } from '../domain/adrUpdate';
import { reconcileOpinionCausality } from '../domain/evalChecklistOpinion';
import { compileRules } from '../domain/governance/ruleCompiler';
import { classifySlotValues, isExtremeLengthRestriction } from '../domain/governance/ruleConflicts';
import {
  buildDefaultSaeItems,
  hasObjectiveSevereEvidence,
  inferObjectiveCtcaeFromCase,
  reconcileOpinionSeverity,
} from '../domain/severityInference';
import { deriveClinicalFacts, deriveClinicalFactsForPair, deriveTemporalEvidence } from '../domain/temporalFacts';
import type { AdrCase, AdrRow, SuspectRow } from '../types/adr';
import type { ClinicalFactsPayload } from '../services/tauri/clinical';
import { verifyTier1GuidelineAudit } from '../domain/verification/guidelineAudit';
import { attachFallbackEvidenceSpans } from '../workspace/ai/evidenceSpanFallback';
import { runLongEmrPipeline } from '../workspace/ai/longEmrPipeline';
import { attachReplyEvidenceSpans } from '../workspace/ai/reviewReplySpans';
import { buildStepAPrompt, buildStepBContext, splitEmrIntoChunks } from '../utils/promptStages';
import { DEFAULT_WRITING_SETTINGS } from '../utils/a4Writing';

const adr = (over: Partial<AdrRow> = {}): AdrRow => ({
  term: '발진', meddra: '', startDate: '', endDate: '', timeNote: '', outcome: '', sae: '비중대', action: '', ...over,
});
const suspect = (over: Partial<SuspectRow> = {}): SuspectRow => ({
  drug: '합성약 A 10mg', kpicQuery: '', dose: '', doseNote: '', freq: '', interval: '', startDate: '',
  endDate: '', indication: '', meddraCode: '', action: '', rechallenge: '', lot: '', ...over,
});
const factsBase = (over: Partial<ClinicalFactsPayload> = {}): ClinicalFactsPayload => ({
  temporalOk: true, temporalState: 'plausible_dated', dechallengeImproved: true, priorExposureAdr: null,
  concomCanExplain: false, nonDrugExplain: false, labelStatus: 'unknown', rechallengeRecurred: false,
  specificTestPositive: null, placeboRecurred: null, toxicLevelDetected: null, doseDependent: null,
  objectiveEvidence: false, delayedAfterStop: false, firstDoseIrr: false, ctcaeGrade: 0,
  saeHospitalization: false, saeMedicallyImportant: false, ...over,
});

describe('CodeRabbit review fixes — rules, verification, retrieval (synthetic)', () => {
  test('rule conflicts allow overlapping ranges, separate sections, prohibited lists, and extreme bounds', () => {
    const overlap = compileRules({
      reportConfig: {
        ...DEFAULT_REPORT_CONFIG,
        activeEvaluationStyleRules: ['최소 2문장 이상 상세히 쓴다.'],
        customRules: [{ id: 'r_max', text: '최대 3문장 이내로 쓴다.', enabled: true }],
      },
    });
    expect(overlap.conflicts.some((item) => item.axis === 'length_bound')).toBe(false);
    expect(overlap.notApplied.some((item) => item.reason.includes('충돌'))).toBe(false);
    const sections = compileRules({
      reportConfig: {
        ...DEFAULT_REPORT_CONFIG,
        activeEvaluationStyleRules: ['검토의견에 문헌 근거를 포함한다.'],
        customRules: [{ id: 'g_other', text: '타과 경과는 제외한다.', enabled: true }],
      },
    });
    expect(sections.conflicts.some((item) => item.axis === 'section_inclusion')).toBe(false);
    expect(classifySlotValues('목록은 쓰지 말고 문단형 줄글로 작성한다.').structure).toBe('prose');
    expect(isExtremeLengthRestriction('검토의견은 12문장 이내로 작성한다.')).toBe(false);
    expect(isExtremeLengthRestriction('검토의견은 2줄 이내로 작성한다.')).toBe(true);
  });

  test('same-scope conflicted rules do not remove lower rules and extra instructions stay live', () => {
    const compiled = compileRules({
      reportConfig: {
        ...DEFAULT_REPORT_CONFIG,
        activeEvaluationStyleRules: ['원문 전체를 빠짐없이 보존하고 검토의견은 줄글로 쓴다.', '핵심만 요약한다.'],
        customRules: [{ id: 'g_list', text: '검토의견은 목록으로 쓴다.', enabled: true }],
      },
    });
    expect(compiled.conflicts.some((item) => item.axis === 'extraction_scope' && item.higherScope === 'profile' && item.lowerScope === 'profile')).toBe(true);
    expect(compiled.applied.some((item) => item.scope === 'profile' && item.text === '핵심만 요약한다.')).toBe(true);
    expect(compiled.applied.some((item) => item.scope === 'global' && item.text === '검토의견은 목록으로 쓴다.')).toBe(true);
    const extra = compileRules({
      reportConfig: {
        ...DEFAULT_REPORT_CONFIG,
        activeEvaluationStyleRules: ['검토의견은 존댓말로 쓴다.'],
        customRules: [{ id: 'extra', text: '검토의견은 존댓말로 쓰고 추적 경과를 명확히 적는다.', enabled: true }],
      },
    });
    expect(extra.shadowedRules.some((item) => item.id === 'extra')).toBe(false);
    expect(extra.applied.some((item) => item.scope === 'global' && item.text.includes('추적 경과'))).toBe(true);
  });

  test('defaults honor custom format and active evaluation tools only', () => {
    const custom = compileRules({
      reportConfig: { ...DEFAULT_REPORT_CONFIG, detailStyle: 'prose' },
      writingSettings: { ...DEFAULT_WRITING_SETTINGS, format: 'custom' },
    });
    expect(custom.slots.find((slot) => slot.slot === 'detailStructure')?.value).toContain('사용자 지정 서식');
    const tools = compileRules({
      reportConfig: {
        ...DEFAULT_REPORT_CONFIG,
        evalTools: { who: false, kor: false, naranjo: true, ctcae: false },
      },
    });
    const toolMention = tools.slots.find((slot) => slot.slot === 'toolMention')?.value ?? '';
    expect(toolMention).toContain('Naranjo');
    expect(toolMention).not.toContain('WHO-UMC');
  });

  test('V5 flags contradictory Unassessable, unknown alternative causes, and explicit opinion grades', () => {
    const contradictory = factsBase({ temporalOk: null, temporalState: 'contradictory' });
    const contradictoryAudit = verifyTier1GuidelineAudit({
      facts: contradictory, ruleWho: 'Unlikely (가능성 적음)', aiWho: 'Unassessable (평가불가)',
    });
    expect(contradictoryAudit.violations.some((item) => item.message.includes('시간 역전'))).toBe(true);
    const unknownAlternative = verifyTier1GuidelineAudit({
      facts: factsBase({ concomCanExplain: null }),
      ruleWho: 'Probable (상당히 확실함)',
    });
    expect(unknownAlternative.violations.some((item) => item.message.includes('대체 원인'))).toBe(true);
    const explicitOpinion = verifyTier1GuidelineAudit({
      facts: factsBase(),
      ruleWho: 'Probable (상당히 확실함)',
      opinion: '종합하면 WHO-UMC 기준 Certain으로 판단합니다.',
    });
    expect(explicitOpinion.violations.some((item) => item.message.includes('재투여'))).toBe(true);
  });

  test('fallback spans use word boundaries and exclude negated drug lines', () => {
    const doc = {
      spans: [
        { spanId: 'S1', seq: 1, rawExcerpt: 'trash disposal note' },
        { spanId: 'S2', seq: 2, rawExcerpt: 'rash noted on arm' },
        { spanId: 'S3', seq: 3, rawExcerpt: 'Zocor 복용 없음' },
      ],
      annotations: [
        { spanId: 'S1', polarity: 'affirmed', temporality: 'current', adminStatus: 'unknown' },
        { spanId: 'S2', polarity: 'affirmed', temporality: 'current', adminStatus: 'unknown' },
        { spanId: 'S3', polarity: 'negated', temporality: 'current', adminStatus: 'unknown' },
      ],
      curation: [],
    } as unknown as Parameters<typeof attachFallbackEvidenceSpans>[0];
    const rows = {
      adrRows: [adr({ term: 'rash' })],
      suspectRows: [suspect({ drug: 'Zocor' })],
    };
    attachFallbackEvidenceSpans(doc, rows);
    expect(rows.adrRows[0].evidenceSpans?.map((ref) => ref.spanId)).toEqual(['S2']);
    expect(rows.suspectRows[0].evidenceSpans).toBeUndefined();
  });

  test('short review span restoration prefers the adr-update block and validates malformed rows', () => {
    const reply = [
      '```json', '{"adrRows":[{"term":"발진","evidenceSpans":[{"spanId":"S9000","quote":"예시"}]}]}', '```',
      '```adr-update',
      '{"adrRows":[null,{"term":"발진","evidenceSpans":[null,{"span_id":"S0001","quote":"실제"},{"spanId":"S0002"}]}]}',
      '```',
    ].join('\n');
    const parsed = parseAdrUpdateResponse(reply);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(() => attachReplyEvidenceSpans(parsed, reply)).not.toThrow();
    expect(parsed.data.adrRows?.[0]?.evidenceSpans?.map((ref) => ref.spanId)).toEqual(['S0001', 'S0002']);
  });

  test('long EMR pipeline keeps V1-flagged rows with warning, passes options, and propagates opinion failure', async () => {
    const raw = '합성약 A 10mg 투여 후 발진이 발생하였다. 중단 후 호전되었다.';
    const rows = {
      adrRows: [adr({ startDate: '2026-11-02', evidenceSpans: [{ spanId: 'S9999', quote: '없는 인용' }] })],
      suspectRows: [suspect({ startDate: '2026-11-01', action: '투여중지' })],
      concomRows: [],
    };
    const prompts: string[] = [];
    let evaluatedRows: unknown = null;
    const fetchEvidence = vi.fn(async () => []);
    const output = await runLongEmrPipeline({
      rawEmr: raw,
      caseId: 'case_cr_pipeline',
      reportConfig: DEFAULT_REPORT_CONFIG,
      writingSettings: { ...DEFAULT_WRITING_SETTINGS, extractionScope: 'core_adr_focused' },
      caseRules: ['원문 전체를 빠짐없이 보존한다.'],
      reviewInstruction: '중대성만 다시 확인해 주세요.',
      skipLiterature: true,
      fetchEvidence,
      evaluateRules: (candidate) => {
        evaluatedRows = candidate.adrRows;
        return { who: 'Possible (가능함)' };
      },
      callAi: async (prompt, meta) => {
        prompts.push(prompt);
        if (meta.stage === 'extract' || meta.stage === 'repair') return JSON.stringify(rows);
        return JSON.stringify({ opinion: '검토의견입니다.', causality: { who: 'Possible (가능함)' } });
      },
    });
    expect(fetchEvidence).not.toHaveBeenCalled();
    expect(evaluatedRows).toHaveLength(1);
    expect(output.rows.adrRows).toHaveLength(1);
    expect(output.violations.some((item) => item.code === 'V1' && item.severity === 'warning')).toBe(true);
    expect(prompts.filter((prompt) => prompt.includes('중대성만 다시 확인해 주세요.')).length).toBeGreaterThanOrEqual(2);
    expect(prompts.some((prompt) => prompt.includes('추출 범위: 원문 포괄 보존'))).toBe(true);

    const failed = await runLongEmrPipeline({
      rawEmr: raw,
      caseId: 'case_cr_pipeline_fail',
      reportConfig: DEFAULT_REPORT_CONFIG,
      callAi: async (_prompt, meta) => {
        if (meta.stage === 'extract') return JSON.stringify(rows);
        if (meta.stage === 'repair') return JSON.stringify(rows);
        throw new Error('의견 합성 실패');
      },
    });
    // P0-2 계약: 유효한 Step A 표가 있는 상태에서 Step C 의견만 실패하면 error로 표를 버리지 않고
    // opinionMissing/opinionError로 실패 사유를 전파하며 검증된 표(suspectRows)를 보존한다.
    expect(failed.ok).toBe(false);
    expect(failed.error).toBeUndefined();
    expect(failed.opinionMissing).toBe(true);
    expect(failed.opinionError).toContain('의견 합성 실패');
    expect(failed.rows.suspectRows).toHaveLength(1);
    expect(failed.opinionCalls).toBe(1);
    expect(failed.llmCalls).toBeGreaterThanOrEqual(2);
  });

  test('prompt stages keep chunk limits, link-only labels, and full span tails', () => {
    const raw = `머리${'가'.repeat(11_997)}\n꼬리`;
    const chunks = splitEmrIntoChunks(raw, 12_000);
    expect(chunks.every((chunk) => chunk.text.length <= 12_000)).toBe(true);
    const linkOnly = buildStepBContext({
      evidence: [{
        drug: '합성약 A', role: '의심약', status: '직접 링크 연결됨 (본문 미추출)', quote: '',
        sourceLabel: 'MFDS', url: 'https://example.test/label',
      }],
    });
    expect(linkOnly).toContain('본문 미추출');
    expect(linkOnly).not.toContain('():');
    const longSpan = {
      spanId: 'S0001', rawExcerpt: `${'가'.repeat(1_200)}UNIQUE_TAIL_MARKER`,
    } as unknown as Parameters<typeof buildStepAPrompt>[0]['spans'][number];
    const stepA = buildStepAPrompt({ spans: [longSpan], extractionScopeText: '원문 포괄 보존' });
    expect(stepA).toContain('UNIQUE_TAIL_MARKER');
    expect(stepA).toContain('추출 범위: 원문 포괄 보존');
  });

  test('temporal and severity guards reject negated stop/recovery and unrelated pair evidence', () => {
    expect(deriveTemporalEvidence(['2026-05'], ['2026-05-01'], '발진', false)).toEqual({ temporalOk: null, temporalState: 'missing_supplementable' });
    const scoped: AdrCase = {
      ...createBlankCase(), id: 'synth_cr_temporal', isBlank: false,
      detail: '합성알파약 투여 후 발진이 발생하였다. 발진 당시 BT 38.4°C 였다.',
      adrRows: [adr({ term: '발진', startDate: '', outcome: '회복됨' }), adr({ term: '오심', startDate: '' })],
      suspectRows: [
        suspect({ drug: '합성알파약', action: '', startDate: '2026-11-01' }),
        suspect({ drug: '합성베타약', action: '', startDate: '2026-11-05' }),
      ],
    };
    const pairA = deriveClinicalFactsForPair(scoped, scoped.adrRows[0], scoped.suspectRows[0]);
    expect(pairA.temporalOk).toBe(true);
    expect(pairA.objectiveEvidence).toBe(true);
    expect(pairA.dechallengeImproved).toBeNull();
    const pairB = deriveClinicalFactsForPair(scoped, scoped.adrRows[1], scoped.suspectRows[1]);
    expect(pairB.temporalOk).toBeNull();
    expect(pairB.objectiveEvidence).toBe(false);
    const noStop: AdrCase = {
      ...createBlankCase(), id: 'synth_cr_nostop', isBlank: false,
      detail: '합성약 X를 중단하지 않고 발진은 호전됨.',
      adrRows: [adr({ term: '발진', outcome: '회복됨' })],
      suspectRows: [suspect({ drug: '합성약 X', action: '' })],
    };
    expect(deriveClinicalFacts(noStop)?.dechallengeImproved).toBeNull();
    const notImproved: AdrCase = {
      ...createBlankCase(), id: 'synth_cr_notimproved', isBlank: false,
      detail: '합성약 X 중단 후 발진이 호전되지 않았다.',
      adrRows: [adr({ term: '발진', outcome: '' })],
      suspectRows: [suspect({ drug: '합성약 X', action: '투여중지' })],
    };
    expect(deriveClinicalFacts(notImproved)?.dechallengeImproved).toBe(false);
    expect(hasObjectiveSevereEvidence('호중구감소 환자에게 G-CSF 투여 예정이다.')).toBe(false);
    const fever = {
      ...createBlankCase(),
      detail: '발열 40.5°C가 2시간 지속됨. 관찰 시작 후 48시간 경과.',
      adrRows: [adr({ term: '발열' })],
    };
    expect(inferObjectiveCtcaeFromCase(fever)?.grade).toBe(3);
    const nonSerious = {
      ...createBlankCase(),
      adrRows: [adr({ term: '발진', sae: '비중대' }), adr({ term: '오심', sae: '비중대' })],
    };
    expect(buildDefaultSaeItems(nonSerious).every((item) => item.state === 'no')).toBe(true);
    expect(reconcileOpinionSeverity('  [중대한 이상사례]  첫째 줄\n\n들여쓰기 유지', nonSerious)).toBe('  첫째 줄\n\n들여쓰기 유지');
  });

  test('opinion reconciliation matches unique pairs and preserves paragraphs on apply', () => {
    const summary = {
      ...createBlankCase().evalSummary,
      who: 'Possible (가능함)', kor: '4점 (Possible)', naranjo: '4점 (Possible)',
      pairEvals: [
        { id: 'p1', term: '발진', drug: '합성약 A', who: 'Possible (가능함)', kor: '4점 (Possible)', naranjo: '4점 (Possible)', ctcae: '', sae: '비중대', outcome: '' },
        { id: 'p2', term: '중증 두드러기', drug: '합성약 A', who: 'Probable (상당히 확실함)', kor: '6점 (Probable)', naranjo: '5점 (Probable)', ctcae: '', sae: '비중대', outcome: '' },
      ],
    };
    const opinion = '첫 문단입니다.\n\n합성약 A 발진은 WHO-UMC Possible로 평가합니다.';
    const result = reconcileOpinionCausality(opinion, summary);
    expect(result.conflicts).toHaveLength(0);
    const korean = reconcileOpinionCausality('합성약 A 발진은 Possible (확실함)로 평가합니다.', summary);
    expect(korean.conflicts.some((item) => item.reason.includes('한국어 표기'))).toBe(true);
    // [0.1.46 PART A 변경] 기존부터 한·영 병기가 어긋난 표기는 임의 보정하지 않고 확인 전용으로 남긴다.
    const synced = reconcileOpinionCausality('합성약 A 발진은 Possible (확실함)로 평가합니다.', summary, { apply: true });
    expect(synced.opinion).toBe('합성약 A 발진은 Possible (확실함)로 평가합니다.');
    expect(synced.conflicts[0]).toMatchObject({ field: 'who', applied: false, autoFixable: false });
    const paragraphs = reconcileOpinionCausality(
      '첫 문단입니다.\n\n합성약 A 발진은 WHO-UMC Probable로 평가합니다.',
      summary,
      { apply: true },
    );
    expect(paragraphs.opinion).toBe('첫 문단입니다.\n\n합성약 A 발진은 WHO-UMC Possible로 평가합니다.');
    // 자유서술 접두("투여 후 발진은")가 붙은 문장은 확인 전용으로 원문을 보존한다.
    const prose = reconcileOpinionCausality(
      '첫 문단입니다.\n\n합성약 A 투여 후 발진은 WHO-UMC Probable로 평가합니다.',
      summary,
      { apply: true },
    );
    expect(prose.opinion).toBe('첫 문단입니다.\n\n합성약 A 투여 후 발진은 WHO-UMC Probable로 평가합니다.');
    expect(prose.conflicts[0]).toMatchObject({ field: 'who', applied: false, autoFixable: false });
  });

  test('pair label status matches normalized drug names rather than first token', () => {
    const c: AdrCase = {
      ...createBlankCase(), id: 'synth_label', isBlank: false, detail: '합성',
      adrRows: [adr({ term: '발진' })],
      suspectRows: [suspect({ drug: 'insulin glargine 100units' })],
      evidence: [{
        drug: 'insulin lispro', role: '의심약', status: '라벨', quote: '', sourceLabel: 'OpenFDA', url: '',
      }],
    };
    expect(deriveClinicalFactsForPair(c, c.adrRows[0], c.suspectRows[0]).labelStatus).toBe('unknown');
    expect(deriveClinicalFacts(c)?.labelStatus).toBe('unknown');
  });
});
