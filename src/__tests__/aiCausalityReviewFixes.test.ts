import { describe, expect, test } from 'vitest';
import { createBlankCase, DEFAULT_REPORT_CONFIG } from '../data/seedCases';
import { parseAdrUpdateResponse } from '../domain/adrUpdate';
import {
  CAUSALITY_CHECKLIST_RULE,
  KOR_CHECKLIST_LABELS,
  NARANJO_CHECKLIST_LABELS,
  hasChecklistSelfContradiction,
  hasLockedKorSpecificTestPositive,
  isPositiveRecoveryOutcome,
  sanitizeAndScoreAiChecklist,
} from '../domain/causalityScoring';
import { formatKorSummary, formatNaranjoSummary } from '../domain/causalityRules';
import { indexEmrLocal } from '../domain/emrIndex/index';
import { hasExplicitRecoveryEvidence, selectPairScopedDetail } from '../domain/evalChecklist';
import { verifyTier1GuidelineAudit } from '../domain/verification/guidelineAudit';
import type { ClinicalFactsPayload } from '../services/tauri/clinical';
import type { AdrCase, AdrRow, CausalityChecklistItem, PairEval, SuspectRow } from '../types/adr';
import type { EmrCurationState, EmrSpan, EmrSpanAnnotation } from '../types/emrIndex';
import { assessAiCausalityUpgrade } from '../utils/clinicalInvariants';
import { runLongEmrPipeline } from '../workspace/ai/longEmrPipeline';
import { hasRowOrSpanRecoveryEvidence, parseStepCReply } from '../workspace/ai/longEmrPipelineSupport';
import { callReviewAi } from '../workspace/ai/reviewAiCall';
import { applyReviewCausalityGuardrails } from '../workspace/ai/reviewCausalityGuard';
import { buildParsedReview } from '../workspace/ai/reviewReplySpans';
import { buildPairEvalsForCase, replaceAiPairEvals } from '../workspace/pairEvaluation';
import type { LlmConfig } from '../types/adr';

const cloudConfig: LlmConfig = {
  provider: 'openAiApi', model: '', ollamaLocalUrl: 'http://127.0.0.1:11434',
  ollamaCloudUrl: 'https://ollama.com', customBaseUrl: '', maskPhiForCloud: true,
  confirmPhiBeforeSend: true, enabledProviders: [], visibleModels: {}, reasoningEffort: 'auto',
};

function adrRow(over: Partial<AdrRow>): AdrRow {
  return { term: '', meddra: '', startDate: '', endDate: '', timeNote: '', outcome: '', sae: '', action: '', ...over };
}

function suspectRow(over: Partial<SuspectRow>): SuspectRow {
  return {
    drug: '', kpicQuery: '', dose: '', doseNote: '', freq: '', interval: '', startDate: '', endDate: '',
    indication: '', meddraCode: '', action: '', rechallenge: '', lot: '', ...over,
  };
}

function korChecklist(overrides: Record<number, Partial<CausalityChecklistItem>> = {}): CausalityChecklistItem[] {
  const base: CausalityChecklistItem[] = [
    { label: '1. 시간적 선후관계', state: 'ok', score: 3, note: '투여 후 발현' },
    { label: '2. 감량 또는 중단', state: 'ok', score: 3, note: '중단 후 호전' },
    { label: '3. 이상사례 과거력', state: 'na', score: 0, note: '과거력 정보 없음' },
    { label: '4. 병용약물', state: 'ok', score: 2, note: '병용약 단독 설명 불가' },
    { label: '5. 비약물요인', state: 'na', score: 0, note: '대체 원인 배제 불완전' },
    { label: '6. 약물에 대해 알려진 정보', state: 'ok', score: 3, note: '허가사항에 반영' },
    { label: '7. 재투약', state: 'na', score: 0, note: '재투여 미시행' },
    { label: '8. 특이적인 검사', state: 'na', score: 0, note: '특이 검사 미시행' },
  ];
  return base.map((item, idx) => ({ ...item, ...overrides[idx + 1] }));
}

function naranjoChecklist(overrides: Record<number, Partial<CausalityChecklistItem>> = {}): CausalityChecklistItem[] {
  const base: CausalityChecklistItem[] = [
    { label: '1. 기존 보고 여부', state: 'ok', score: 1, note: '기존 보고 있음' },
    { label: '2. 의심약 투여 후 발생', state: 'ok', score: 2, note: '투여 후 발생' },
    { label: '3. 중단/길항제 후 호전', state: 'ok', score: 1, note: '중단 후 호전' },
    { label: '4. 재투여 시 재발', state: 'na', score: 0, note: '재투여 미시행' },
    { label: '5. 대체 원인 존재 여부', state: 'ok', score: 2, note: '대체 원인 없음' },
    { label: '6. 위약 투여 시 재발', state: 'na', score: 0, note: '위약 미시행' },
    { label: '7. 혈중 독성 농도', state: 'na', score: 0, note: '측정하지 않음' },
    { label: '8. 용량/속도 반응', state: 'na', score: 0, note: '정보 없음' },
    { label: '9. 과거 유사 반응', state: 'na', score: 0, note: '정보 없음' },
    { label: '10. 객관적 증거', state: 'ok', score: 1, note: '객관적 검사 수치 확인' },
  ];
  return base.map((item, idx) => ({ ...item, ...overrides[idx + 1] }));
}

function factsPayload(over: Partial<ClinicalFactsPayload> = {}): ClinicalFactsPayload {
  return {
    temporalOk: true,
    temporalState: 'plausible_dated',
    dechallengeImproved: true,
    priorExposureAdr: null,
    concomCanExplain: null,
    nonDrugExplain: null,
    labelStatus: 'unknown',
    rechallengeRecurred: null,
    specificTestPositive: null,
    placeboRecurred: null,
    toxicLevelDetected: null,
    doseDependent: null,
    objectiveEvidence: false,
    delayedAfterStop: false,
    firstDoseIrr: false,
    ctcaeGrade: 0,
    saeHospitalization: false,
    saeMedicallyImportant: false,
    ...over,
  };
}

function aiPair(over: Partial<PairEval>): PairEval {
  return {
    id: 'ai_pair_synthetic',
    term: '합성 이상반응',
    drug: '합성약 A',
    who: 'Probable (상당히 확실함)',
    kor: '0점 (Unlikely)',
    naranjo: '0점 (Doubtful)',
    ctcae: 'CTCAE G1 · 비중대',
    sae: '비중대',
    outcome: '회복됨',
    ...over,
  };
}

function longSyntheticRaw(): string {
  const head = '2026-12-01 외래경과: 합성약 A 10mg 투여 시작. 2026-12-02 발진 발생, 투여중지 후 호전되었다.\n';
  const filler = Array.from(
    { length: 260 },
    (_, idx) => `2026-12-03 경과기록 ${idx + 1}: 활력징후 안정 BP 120/80 mmHg.\n`,
  ).join('');
  return head + filler;
}

function pickSafeSpan(doc: ReturnType<typeof indexEmrLocal>): EmrSpan {
  const candidates = doc.spans.filter((span) => {
    const ann = doc.annotations.find((item) => item.spanId === span.spanId);
    const pool = doc.curation.find((item) => item.spanId === span.spanId)?.pool ?? 'active';
    return pool === 'active'
      && span.rawExcerpt.includes('합성약 A')
      && Boolean(ann)
      && ann?.polarity !== 'negated'
      && ann?.temporality !== 'historical'
      && ann?.temporality !== 'scheduled_future'
      && !['ordered_only', 'held', 'not_administered'].includes(ann?.adminStatus ?? '');
  });
  return candidates[0] ?? doc.spans[0];
}

function longStepARows(span: EmrSpan, outcome: string) {
  const quote = span.rawExcerpt.trim().slice(0, 12);
  return {
    adrRows: [adrRow({
      term: '발진', startDate: '2026-12-02', outcome, sae: '비중대',
      evidenceSpans: [{ spanId: span.spanId, quote }],
    })],
    suspectRows: [{
      ...suspectRow({
        drug: '합성약 A', dose: '1', doseNote: '10mg', freq: '1', interval: '1',
        startDate: '2026-12-01', action: '투여중지', rechallenge: '재투여하지 않음',
      }),
      evidenceSpans: [{ spanId: span.spanId, quote }],
    }],
    concomRows: [],
    pairEvals: [{ term: '발진', drug: '합성약 A' }],
    clinicalReasoning: {},
    questions: [],
  };
}

function span(id: string, rawExcerpt: string): EmrSpan {
  return {
    spanId: id, sourceId: 'src_synth', caseId: 'case_synth', seq: 1, nodeLevel: 1,
    docType: 'note', sectionKind: 'note', charStart: 0, charEnd: rawExcerpt.length,
    lineStart: 1, lineEnd: 1, rawExcerpt,
  };
}

function annotation(
  spanId: string,
  over: Partial<EmrSpanAnnotation> = {},
): EmrSpanAnnotation {
  return {
    sourceId: 'src_synth', spanId, polarity: 'affirmed', temporality: 'current',
    adminStatus: 'administered', experiencer: 'patient', entities: [], riskSignals: [],
    ...over,
  };
}

function curation(spanId: string, pool: EmrCurationState['pool']): EmrCurationState {
  return {
    caseId: 'case_synth', sourceId: 'src_synth', spanId, pool, reasonCode: 'synthetic',
    reasonLabel: '합성', promotedBy: 'auto', updatedAt: '2026-12-17T00:00:00.000Z',
  };
}

describe('PR #130 후속 수정 — 1. 장문 분해 Step C 체크리스트·AI 등급 연결', () => {
  test('Step C가 Step A pairEvals와 공유 문항 지침을 받고 aiWho·aiPairs를 파싱해 결정론 스냅·가드까지 전달한다', async () => {
    const raw = longSyntheticRaw();
    const caseId = 'synth_fix_stepc_pairs';
    const doc = indexEmrLocal(raw, caseId, { referenceDate: '2026-12-16' });
    const safeSpan = pickSafeSpan(doc);
    const rows = longStepARows(safeSpan, '회복됨');
    const korItems = korChecklist({ 4: { state: 'ok', score: 2, note: '병용약 단독 설명 불가(+2)' } });
    const naranjoItems = naranjoChecklist({ 5: { state: 'ok', score: 2, note: '대체 원인 없음(+2)' } });
    const prompts: string[] = [];
    const output = await runLongEmrPipeline({
      rawEmr: raw,
      caseId,
      reportConfig: DEFAULT_REPORT_CONFIG,
      doc,
      enableChunkMap: false,
      facts: factsPayload({ temporalOk: true, temporalState: 'plausible_dated', dechallengeImproved: true }),
      ruleEval: { who: 'Possible (가능함)' },
      callAi: async (prompt, meta) => {
        if (meta.stage === 'extract') return JSON.stringify(rows);
        prompts.push(prompt);
        return JSON.stringify({
          opinion: '발진은 투여 중단 후 호전되었으며 WHO-UMC Probable로 판단합니다.',
          causality: {
            who: 'Probable (상당히 확실함)',
            pairs: [{
              term: '발진', drug: '합성약 A', who: 'Probable (상당히 확실함)',
              kor: '9점 (Probable)', naranjo: '7점 (Probable)', ctcae: 'CTCAE G2',
              korItems, naranjoItems,
            }],
          },
        });
      },
    });
    expect(prompts[0]).toContain('[Step A 쌍 연결]');
    expect(prompts[0]).toContain('- 발진 ↔ 합성약 A');
    expect(prompts[0]).toContain('causality.pairs[]');
    expect(prompts[0]).toContain(CAUSALITY_CHECKLIST_RULE);
    expect(prompts[0]).toContain(KOR_CHECKLIST_LABELS.join(' / '));
    expect(prompts[0]).toContain(NARANJO_CHECKLIST_LABELS.join(' / '));
    expect(output.aiWho).toBe('Probable (상당히 확실함)');
    expect(output.aiPairs).toHaveLength(1);
    expect(output.aiPairs?.[0].korItems).toHaveLength(8);
    expect(output.aiPairs?.[0].naranjoItems).toHaveLength(10);
    expect(output.aiPairs?.[0].korItems?.[3]).toMatchObject({
      score: 2,
      note: '병용약 단독 설명 불가(+2)',
    });
    const parsed = buildParsedReview(output);
    expect(parsed?.ok).toBe(true);
    if (!parsed?.ok) return;
    expect(parsed.data.causality?.who).toBe('Probable (상당히 확실함)');
    const parsedPair = parsed.data.causality?.pairs?.[0];
    expect(parsedPair).toMatchObject({
      term: '발진', drug: '합성약 A', who: 'Probable (상당히 확실함)',
      kor: '9점 (Probable)', naranjo: '7점 (Probable)', ctcae: 'CTCAE G2',
    });
    expect(parsedPair?.korItems).toHaveLength(8);
    expect(parsedPair?.naranjoItems).toHaveLength(10);
    expect(parsedPair?.korItems?.[3]).toMatchObject({ score: 2, note: '병용약 단독 설명 불가(+2)' });
    const baseCase: AdrCase = {
      ...createBlankCase(),
      id: 'synth_fix_stepc_pair_eval',
      detail: raw,
      adrRows: rows.adrRows,
      suspectRows: rows.suspectRows as SuspectRow[],
    };
    const evals = await buildPairEvalsForCase(
      baseCase,
      'clinical',
      replaceAiPairEvals(parsed.data.causality?.pairs ?? [], []),
    );
    expect(evals[0].who).toBe('Probable (상당히 확실함)');
    expect(evals[0].gradeConflict).toBeUndefined();
    expect(evals[0].korItems).toHaveLength(8);
    expect(evals[0].naranjoItems).toHaveLength(10);
    expect(evals[0].kor).toBe(formatKorSummary(evals[0].korItems ?? []));
    expect(evals[0].naranjo).toBe(formatNaranjoSummary(evals[0].naranjoItems ?? []));
    expect(evals[0].korItems?.[3]).toMatchObject({ score: 2, note: '병용약 단독 설명 불가(+2)' });
  });

  test('Step C 수리 응답이 pairs를 생략하면 기존 aiPairs를 유지하고 pairs 없는 초기 응답도 안전 폴백한다', async () => {
    const raw = longSyntheticRaw();
    const caseId = 'synth_fix_stepc_repair';
    const doc = indexEmrLocal(raw, caseId, { referenceDate: '2026-12-16' });
    const safeSpan = pickSafeSpan(doc);
    const rows = longStepARows(safeSpan, '회복중');
    const initialPairs = [{
      term: '발진', drug: '합성약 A', who: 'Probable (상당히 확실함)',
      korItems: korChecklist(), naranjoItems: naranjoChecklist(),
    }];
    const output = await runLongEmrPipeline({
      rawEmr: raw,
      caseId,
      reportConfig: DEFAULT_REPORT_CONFIG,
      doc,
      enableChunkMap: false,
      facts: factsPayload({ temporalOk: true, temporalState: 'plausible_dated', dechallengeImproved: true }),
      ruleEval: { who: 'Possible (가능함)' },
      callAi: async (_prompt, meta) => {
        if (meta.stage === 'extract') return JSON.stringify(rows);
        if (meta.stage === 'repair') {
          return JSON.stringify({
            opinion: '발진은 회복중으로 판단합니다.',
            causality: { who: 'Possible (가능함)' },
          });
        }
        return JSON.stringify({
          opinion: '발진은 회복됨으로 판단합니다.',
          causality: { who: 'Possible (가능함)', pairs: initialPairs },
        });
      },
    });
    expect(output.repairCalls).toBe(1);
    expect(output.opinion).toBe('발진은 회복중으로 판단합니다.');
    expect(output.aiWho).toBe('Possible (가능함)');
    expect(output.aiPairs?.[0].who).toBe('Probable (상당히 확실함)');
    expect(output.aiPairs?.[0].korItems).toHaveLength(8);
    expect(output.aiPairs?.[0].naranjoItems).toHaveLength(10);
    expect(parseStepCReply(
      JSON.stringify({ opinion: '의견', causality: { who: 'Possible (가능함)' } }),
      initialPairs,
    ).aiPairs).toEqual(initialPairs);
    expect(parseStepCReply(
      JSON.stringify({ opinion: '의견', causality: { who: 'Possible (가능함)' } }),
    ).aiPairs).toEqual([]);
  });
});

describe('PR #130 후속 수정 — 2. 회복 근거 오탐·범위·이전 표 참조 정리', () => {
  test('isPositiveRecoveryOutcome과 hasExplicitRecoveryEvidence가 부정·미상·과거력·회복실을 배제한다', () => {
    for (const negative of ['회복되지 않음', '미회복', '호전 없음', '호전되지 않음', '미호전', '지속', '악화', '미상', '불명', '모름', '알 수 없음']) {
      expect(isPositiveRecoveryOutcome(negative)).toBe(false);
    }
    for (const positive of ['회복됨', '회복중', '호전', '해소', '소실', '완화', '정상화', 'resolved', 'improved']) {
      expect(isPositiveRecoveryOutcome(positive)).toBe(true);
    }
    expect(hasExplicitRecoveryEvidence('수술 후 회복실 경유')).toBe(false);
    expect(hasExplicitRecoveryEvidence('발진은 호전 없음')).toBe(false);
    expect(hasExplicitRecoveryEvidence('not improved after stopping')).toBe(false);
    expect(hasExplicitRecoveryEvidence('no recovery after stopping')).toBe(false);
    expect(hasExplicitRecoveryEvidence('2년 전 손목 통증은 회복됨')).toBe(false);
    expect(hasExplicitRecoveryEvidence('과거력: 발진 회복됨')).toBe(false);
    expect(hasExplicitRecoveryEvidence('중단 후 발진 호전')).toBe(true);
  });

  test('합성 2종 시나리오에서 회복실·과거력·타 증상 회복·호전 없음이 현재 발진의 AI Probable을 통과시키지 않는다', async () => {
    const first: AdrCase = {
      ...createBlankCase(),
      id: 'synth_fix_recovery_history',
      detail: '수술 후 회복실 경유, 2년 전 손목 통증은 회복됨. 현재 투약 유지 중이며 발진은 호전 없음',
      adrRows: [adrRow({ term: '발진', startDate: '2026-01-02', outcome: '호전 없음', sae: '비중대' })],
      suspectRows: [suspectRow({
        drug: '합성약 A', startDate: '2026-01-01', action: '용량변경없음', rechallenge: '재투여하지 않음',
      })],
    };
    const firstResult = await buildPairEvalsForCase(first, 'clinical', [
      aiPair({ term: '발진', who: 'Probable (상당히 확실함)', korItems: korChecklist(), naranjoItems: naranjoChecklist() }),
    ]);
    expect(firstResult[0].who).not.toMatch(/Probable|Certain/);
    expect(firstResult[0].gradeConflict).toContain('중단 후 호전 여부 미상');
    // WHO 상향은 차단하되 유효한 AI 한국형·Naranjo 문항은 보존하므로 출처는 ai다.
    expect(firstResult[0].source).toBe('ai');

    const second: AdrCase = {
      ...createBlankCase(),
      id: 'synth_fix_recovery_other_adr',
      detail: '2026-01-01 합성약 A 투여 후 구역과 발진이 발생하였다. 구역은 회복됨. 발진은 투여중지 후 결과 모름이며 지속.',
      adrRows: [
        adrRow({ term: '구역', startDate: '2026-01-02', outcome: '회복됨', sae: '비중대' }),
        adrRow({ term: '발진', startDate: '2026-01-02', outcome: '모름', sae: '비중대' }),
      ],
      suspectRows: [suspectRow({
        drug: '합성약 A', startDate: '2026-01-01', action: '투여중지', rechallenge: '재투여하지 않음',
      })],
    };
    expect(selectPairScopedDetail(second, '발진', '합성약 A')).not.toContain('구역은 회복됨');
    const secondResult = await buildPairEvalsForCase(second, 'clinical', [
      aiPair({ term: '발진', who: 'Probable (상당히 확실함)', korItems: korChecklist(), naranjoItems: naranjoChecklist() }),
    ]);
    const rash = secondResult.find((pair) => pair.term === '발진');
    expect(rash?.who).not.toMatch(/Probable|Certain/);
    expect(rash?.gradeConflict).toContain('중단 후 호전 여부 미상');
  });

  test('스팬 회복 근거는 연결된 현재 이상반응의 활성 스팬만 보며 과거력·부정·예정·미투약·접힘을 제외한다', () => {
    const active = span('S1', '발진은 중단 후 회복됨');
    const other = span('S2', '구역은 회복됨');
    const noRecovery = span('S3', '발진은 지속됨');
    const activeRows = [adrRow({ term: '발진', outcome: '모름', evidenceSpans: [{ spanId: 'S3' }] })];
    expect(hasRowOrSpanRecoveryEvidence({
      adrRows: activeRows,
      spans: [noRecovery, other],
      annotations: [annotation('S3'), annotation('S2')],
      curation: [curation('S3', 'active'), curation('S2', 'active')],
    })).toBe(false);
    expect(hasRowOrSpanRecoveryEvidence({
      adrRows: [adrRow({ term: '발진', outcome: '모름' })],
      spans: [active],
      annotations: [annotation('S1')],
      curation: [curation('S1', 'active')],
    })).toBe(true);
    for (const [ann, pool] of [
      [annotation('S1', { temporality: 'historical' }), 'active'],
      [annotation('S1', { polarity: 'negated' }), 'active'],
      [annotation('S1', { temporality: 'scheduled_future' }), 'active'],
      [annotation('S1', { adminStatus: 'not_administered' }), 'active'],
      [annotation('S1'), 'folded'],
    ] as const) {
      expect(hasRowOrSpanRecoveryEvidence({
        adrRows: [adrRow({ term: '발진', outcome: '모름' })],
        spans: [active],
        annotations: [ann],
        curation: [curation('S1', pool)],
      })).toBe(false);
    }
    expect(hasRowOrSpanRecoveryEvidence({
      adrRows: [adrRow({ term: '발진', outcome: '회복중' })],
    })).toBe(true);
    expect(hasRowOrSpanRecoveryEvidence({
      adrRows: [adrRow({ term: '발진', outcome: '호전 없음' })],
      fallbackText: '2년 전 손목 통증은 회복됨',
    })).toBe(false);
    expect(hasRowOrSpanRecoveryEvidence({
      adrRows: [adrRow({ term: '발진', outcome: '모름' })],
      fallbackText: '수술 후 회복실 경유',
    })).toBe(false);
    expect(hasRowOrSpanRecoveryEvidence({
      adrRows: [adrRow({ term: '발진', outcome: '모름' })],
      fallbackText: '중단 후 발진 호전',
    })).toBe(true);
  });

  test('단문 리뷰 V5는 이전 표가 아니라 새 응답의 회복 결과를 쓰고, AI가 모른다고 하면 평가자가 적은 결과를 쓴다', async () => {
    const raw = '2026-01-01 합성약 A 10mg 투여 후 2026-01-02 발진이 발생하였다. 이후 경과는 기록되지 않았다.';
    const runLegacy = async (caseId: string, oldOutcome: string, newOutcome: string) => {
      const suspect = suspectRow({
        drug: '합성약 A 10mg', kpicQuery: '합성약 A', dose: '1', doseNote: '10mg',
        freq: '1', interval: '1', startDate: '2026-01-01', action: '용량변경없음', rechallenge: '재투여하지 않음',
      });
      const adr = adrRow({ term: '발진', startDate: '2026-01-02', outcome: newOutcome, sae: '비중대' });
      const reply = '```adr-update\n' + JSON.stringify({
        adrRows: [adr],
        suspectRows: [suspect],
        concomRows: [],
        opinion: newOutcome === '회복됨' ? '발진은 회복됨으로 판단합니다.' : '발진은 지속되어 호전되지 않았습니다.',
        causality: { who: 'Probable (상당히 확실함)' },
      }) + '\n```';
      const parsed = parseAdrUpdateResponse(reply);
      expect(parsed.ok).toBe(true);
      const working: AdrCase = {
        ...createBlankCase(),
        id: caseId,
        isBlank: false,
        rawEmr: raw,
        detail: raw,
        adrRows: [adrRow({ term: '발진', startDate: '2026-01-02', outcome: oldOutcome, sae: '비중대' })],
        suspectRows: [suspect],
      };
      return callReviewAi({
        working, userPrompt: '리뷰해 주세요.', reportConfig: DEFAULT_REPORT_CONFIG, caseRules: [], policy: 'clinical',
        userRefs: [], pathBCases: [], evidence: [], confirmedAnswers: [],
        llmConfig: cloudConfig, providerStatuses: [], signal: new AbortController().signal,
        reportProgress: () => undefined, onAttempt: () => undefined,
        callAiWithAdrJsonRetry: async () => ({
          live: { ok: true, data: { reply, providerUsed: 'synthetic', phiMasked: false } },
          parsed,
        }),
      });
    };
    const recoveryErrors = (result: Awaited<ReturnType<typeof runLegacy>>) =>
      (result.verification?.violations ?? []).filter(
        (item) => item.code === 'V5' && item.message.startsWith('AI 판정')
          && item.message.includes('중단·감량 후 호전이 확인되지 않았는데 Probable 이상'),
      );
    expect(recoveryErrors(await runLegacy('synth_fix_review_old_recovered', '회복됨', '회복되지 않음'))).toHaveLength(1);
    expect(recoveryErrors(await runLegacy('synth_fix_review_kept_recovered', '회복됨', '모름'))).toHaveLength(0);
    expect(recoveryErrors(await runLegacy('synth_fix_review_both_unknown', '모름', '모름'))).toHaveLength(1);
    expect(recoveryErrors(await runLegacy('synth_fix_review_new_recovered', '모름', '회복됨'))).toHaveLength(0);
  });
});

describe('PR #130 후속 수정 — 3. 잠금·폴백 문항을 AI 자기모순에서 제외', () => {
  test('aiAuthoredItems는 잠금·폴백 병합 전 AI가 제출한 비잠금 슬롯만 담는다', () => {
    const raw = korChecklist();
    const fallback = [{ label: '2. 감량 또는 중단', state: 'ok' as const, score: 3, note: '규칙 폴백' }];
    const lockedItem: CausalityChecklistItem = {
      label: '4. 병용약물', state: 'no', score: -3, note: '사용자 잠금', locked: true,
    };
    const partialRaw = [
      { label: '1. 시간적 선후관계', state: 'ok' as const, score: 5, note: '비공식' },
      lockedItem,
    ];
    const sanitized = sanitizeAndScoreAiChecklist(partialRaw, 'kor', [lockedItem], fallback);
    expect(sanitized?.items).toHaveLength(8);
    expect(sanitized?.items[1]).toMatchObject({ score: 3, note: '규칙 폴백' });
    expect(sanitized?.items[3]).toMatchObject({ score: -3, note: '사용자 잠금', locked: true });
    expect(sanitized?.aiAuthoredItems).toHaveLength(1);
    expect(sanitized?.aiAuthoredItems[0]).toMatchObject({
      label: '1. 시간적 선후관계', score: 3, note: '비공식', locked: false,
    });
    const lockedOverride = sanitizeAndScoreAiChecklist(
      raw,
      'kor',
      [{ label: '5. 비약물요인', state: 'no', score: -1, note: '사용자 잠금', locked: true }],
    );
    expect(lockedOverride?.aiAuthoredItems.some((item) => item.label.startsWith('5.'))).toBe(false);
    expect(lockedOverride?.aiAuthoredItems).toHaveLength(7);
    expect(lockedOverride?.items[4]).toMatchObject({ score: -1, locked: true });
  });

  test('사용자가 한국형 4번을 -3으로 잠근 뒤 재리뷰해도 AI 자기모순으로 차단하지 않고 잠금을 보존한다', async () => {
    const c: AdrCase = {
      ...createBlankCase(),
      id: 'synth_fix_user_lock_item4',
      detail: '2026-06-01 합성약 A 10mg 투여 후 2026-06-02 발진이 발생하였고 투여중단 후 호전되었다.',
      adrRows: [adrRow({ term: '발진', startDate: '2026-06-02', outcome: '회복됨', sae: '비중대' })],
      suspectRows: [suspectRow({
        drug: '합성약 A', startDate: '2026-06-01', action: '투여중지', rechallenge: '재투여하지 않음',
      })],
    };
    const oldPair = aiPair({
      id: 'old_pair',
      term: '발진',
      drug: '합성약 A',
      who: 'Possible (가능함)',
      korItems: korChecklist({ 4: { state: 'no', score: -3, note: '사용자 잠금', locked: true } }),
      naranjoItems: naranjoChecklist(),
    });
    const incoming = replaceAiPairEvals([{
      term: '발진', drug: '합성약 A', who: 'Probable (상당히 확실함)',
      kor: '0점 (Unlikely)', naranjo: '0점 (Doubtful)', ctcae: 'CTCAE G2',
      sae: '비중대', outcome: '회복됨',
      korItems: korChecklist({ 4: { state: 'ok', score: 2, note: 'AI 병용약 상호작용(+2)' } }),
      naranjoItems: naranjoChecklist(),
    }], [oldPair]);
    const result = await buildPairEvalsForCase(c, 'clinical', incoming);
    expect(result[0].who).toBe('Probable (상당히 확실함)');
    expect(result[0].gradeConflict).toBeUndefined();
    expect(result[0].source).toBe('ai');
    expect(result[0].korItems).toHaveLength(8);
    expect(result[0].korItems?.[3]).toMatchObject({
      label: '4. 병용약물', state: 'no', score: -3, note: '사용자 잠금', locked: true,
    });
    expect(result[0].kor).toBe(formatKorSummary(result[0].korItems ?? []));
    expect(result[0].kor).toBe('6점 (Probable)');
    expect(result[0].korItems?.reduce((sum, item) => sum + item.score, 0)).toBe(6);
    expect(hasChecklistSelfContradiction('Probable (상당히 확실함)', sanitizeAndScoreAiChecklist(
      korChecklist({ 4: { state: 'no', score: -3, note: 'AI 단독 판정' } }),
      'kor',
    )?.aiAuthoredItems)).toContain('AI 자기모순');
  });

  test('같은 등급끼리 자기모순 차단 시 메시지가 체크리스트 근거 모순을 설명한다', () => {
    const same = assessAiCausalityUpgrade('Probable (상당히 확실함)', 'Probable (상당히 확실함)', {
      temporalOk: true,
      dechallengeImproved: true,
      hasRecoveryEvidence: true,
      aiKorItems: korChecklist({ 4: { state: 'no', score: -3, note: '병용약 단독 설명 가능(-3)' } }),
    });
    expect(same.blocked).toBe(true);
    expect(same.message).toContain('체크리스트 근거와 모순됩니다');
    expect(same.message).toContain('규칙 평가표로 대체했습니다');
    expect(same.message).not.toContain('로컬 규칙의 Probable 판정과 근거가 맞지 않습니다');
    const different = assessAiCausalityUpgrade('Possible (가능함)', 'Probable (상당히 확실함)', {
      temporalOk: true,
      dechallengeImproved: true,
      hasRecoveryEvidence: true,
      aiKorItems: korChecklist({ 5: { state: 'no', score: -1, note: '비약물 단독' } }),
    });
    expect(different.blocked).toBe(true);
    expect(different.message).toContain('로컬 규칙의 Possible 판정과 근거가 맞지 않습니다');
  });
});

describe('PR #130 후속 수정 — 4. 특이검사 8번 잠금(+)만 Certain 게이트 예외', () => {
  test('미잠금 AI 8번 +3은 Certain을 우회하지 못하고 사용자가 8번 +3을 직접 잠근 경우에만 허용한다', async () => {
    const c: AdrCase = {
      ...createBlankCase(),
      id: 'synth_fix_specific_test_lock',
      detail: '2026-07-01 합성약 A 투여 후 2026-07-02 발진이 발생하였고 투여중단 후 호전되었다.',
      adrRows: [adrRow({ term: '발진', startDate: '2026-07-02', outcome: '회복됨', sae: '비중대' })],
      suspectRows: [suspectRow({
        drug: '합성약 A', startDate: '2026-07-01', action: '투여중지', rechallenge: '재투여하지 않음',
      })],
    };
    const unlocked = await buildPairEvalsForCase(c, 'clinical', [
      aiPair({
        term: '발진',
        who: 'Certain (확실함)',
        korItems: korChecklist({ 8: { state: 'ok', score: 3, note: 'AI 단독 특이검사 양성 주장' } }),
        naranjoItems: naranjoChecklist(),
      }),
    ]);
    expect(unlocked[0].who).not.toBe('Certain (확실함)');
    expect(unlocked[0].gradeConflict).toContain('재투여 양성 또는 결정적 특이검사 미확인');
    expect(hasLockedKorSpecificTestPositive(unlocked[0].korItems)).toBe(false);

    const locked = await buildPairEvalsForCase(c, 'clinical', [
      aiPair({
        term: '발진',
        who: 'Certain (확실함)',
        korItems: korChecklist({ 8: { state: 'ok', score: 3, note: '사용자 잠금: 특이검사 양성', locked: true } }),
        naranjoItems: naranjoChecklist(),
      }),
    ]);
    expect(hasLockedKorSpecificTestPositive(locked[0].korItems)).toBe(true);
    expect(locked[0].who).toBe('Certain (확실함)');
    expect(locked[0].gradeConflict).toBeUndefined();
    expect(locked[0].source).toBe('ai');

    const lockedZero = await buildPairEvalsForCase(c, 'clinical', [
      aiPair({
        term: '발진',
        who: 'Certain (확실함)',
        korItems: korChecklist({ 8: { state: 'na', score: 0, note: '사용자 잠금: 검사 미시행', locked: true } }),
        naranjoItems: naranjoChecklist(),
      }),
    ]);
    expect(hasLockedKorSpecificTestPositive(lockedZero[0].korItems)).toBe(false);
    expect(lockedZero[0].who).not.toBe('Certain (확실함)');
    expect(lockedZero[0].gradeConflict).toContain('재투여 양성 또는 결정적 특이검사 미확인');

    const caseLocked: AdrCase = {
      ...c,
      evalSummary: {
        ...c.evalSummary,
        korItems: korChecklist({ 8: { state: 'ok', score: 3, note: '평가 모달 사용자 잠금', locked: true } }),
      },
    };
    const fromCaseLock = await buildPairEvalsForCase(caseLocked, 'clinical', [
      aiPair({
        term: '발진',
        who: 'Certain (확실함)',
        korItems: korChecklist({ 8: { state: 'ok', score: 3, note: 'AI 특이검사 양성' } }),
        naranjoItems: naranjoChecklist(),
      }),
    ]);
    expect(fromCaseLock[0].who).toBe('Certain (확실함)');
    expect(fromCaseLock[0].gradeConflict).toBeUndefined();
  });
});

describe('PR #130 후속 수정 — 5~7. V5 중복·Naranjo 오경고·Q 접두어 정리', () => {
  test('V5 AI 분기는 시간 역전·보완 불가 상태에서 일반 temporal 오류를 중복 생성하지 않는다', () => {
    const contradictory = verifyTier1GuidelineAudit({
      facts: factsPayload({
        temporalOk: false, temporalState: 'contradictory',
        dechallengeImproved: true, concomCanExplain: false, nonDrugExplain: false,
      }),
      ruleWho: 'Unlikely (가능성 적음)',
      aiWho: 'Probable (상당히 확실함)',
    });
    expect(contradictory.violations).toHaveLength(1);
    expect(contradictory.violations[0].message).toContain('시간 역전');
    expect(contradictory.violations[0].message).not.toContain('시간적 선후관계가 확정되지 않았는데');
    const unverifiable = verifyTier1GuidelineAudit({
      facts: factsPayload({
        temporalOk: null, temporalState: 'missing_unverifiable',
        dechallengeImproved: true, concomCanExplain: false, nonDrugExplain: false,
      }),
      ruleWho: 'Unassessable (평가불가)',
      aiWho: 'Probable (상당히 확실함)',
    });
    expect(unverifiable.violations).toHaveLength(1);
    expect(unverifiable.violations[0].message).toContain('Unassessable');
    expect(unverifiable.violations[0].message).not.toContain('시간적 선후관계가 확정되지 않았는데');
  });

  test('Naranjo 체크리스트가 결정론 스냅·재합산 결과와 일치하면 오경고를 내지 않는다', () => {
    const finalItems = naranjoChecklist();
    const finalSummary = formatNaranjoSummary(finalItems);
    expect(finalSummary).toBe('7점 (Probable)');
    const base = createBlankCase();
    const working: AdrCase = {
      ...base,
      id: 'synth_fix_naranjo_guard',
      opinion: '',
      evalSummary: {
        ...base.evalSummary,
        pairEvals: [{
          id: 'p1', term: '발진', drug: '합성약 A', who: 'Probable (상당히 확실함)',
          kor: '6점 (Probable)', naranjo: finalSummary, ctcae: 'CTCAE G2 · 비중대',
          sae: '비중대', outcome: '회복됨', naranjoItems: finalItems,
        }],
      },
    };
    const staleStringAiPair = aiPair({
      term: '발진',
      drug: '합성약 A',
      who: 'Probable (상당히 확실함)',
      naranjo: '0점 (Doubtful)',
      naranjoItems: naranjoChecklist({ 1: { state: 'ok', score: 5, note: '비공식 점수' } }),
    });
    const warnings = new Set<string>();
    applyReviewCausalityGuardrails(working, [staleStringAiPair], warnings);
    expect(Array.from(warnings).some((item) => item.includes('AI Naranjo'))).toBe(false);

    const mismatchWarnings = new Set<string>();
    applyReviewCausalityGuardrails(working, [aiPair({
      term: '발진',
      drug: '합성약 A',
      who: 'Probable (상당히 확실함)',
      naranjo: '0점 (Doubtful)',
      naranjoItems: naranjoChecklist({ 5: { state: 'no', score: -1, note: '대체 원인 존재' } }),
    })], mismatchWarnings);
    const warningList = Array.from(mismatchWarnings);
    expect(warningList.some((item) => item.includes('AI Naranjo(4점)') && item.includes('최종 평가표(7점)'))).toBe(true);
  });

  test('Q 접두어 라벨을 공식 슬롯으로 인식한다', () => {
    const sanitized = sanitizeAndScoreAiChecklist([
      { label: 'Q5. 대체 원인', state: 'ok', score: 2, note: '대체 원인 없음' },
      { label: 'Q 10) 객관적 증거', state: 'ok', score: 1, note: '검사 확인' },
    ], 'naranjo');
    expect(sanitized?.items[4]).toMatchObject({
      label: '5. 대체 원인 존재 여부', state: 'ok', score: 2, note: '대체 원인 없음',
    });
    expect(sanitized?.items[9]).toMatchObject({
      label: '10. 객관적 증거', state: 'ok', score: 1, note: '검사 확인',
    });
    expect(sanitized?.aiAuthoredItems.map((item) => item.label)).toEqual([
      '5. 대체 원인 존재 여부',
      '10. 객관적 증거',
    ]);
    expect(hasChecklistSelfContradiction(
      'Probable (상당히 확실함)',
      korChecklist({ 4: { label: 'Q4. 병용약물', state: 'no', score: -3 } }),
    )).toContain('AI 자기모순');
  });
});
