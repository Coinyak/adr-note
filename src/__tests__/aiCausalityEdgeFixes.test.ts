import { describe, expect, test } from 'vitest';
import { createBlankCase, DEFAULT_REPORT_CONFIG } from '../data/seedCases';
import { parseAdrUpdateResponse } from '../domain/adrUpdate';
import { hasChecklistSelfContradiction, isPositiveRecoveryOutcome, sanitizeAndScoreAiChecklist } from '../domain/causalityScoring';
import { hasExplicitRecoveryEvidence } from '../domain/evalChecklist';
import { indexEmrLocal } from '../domain/emrIndex/index';
import type { AdrCase, AdrRow, CausalityChecklistItem, LlmConfig, PairEval, SuspectRow } from '../types/adr';
import type { EmrCurationState, EmrSpan, EmrSpanAnnotation } from '../types/emrIndex';
import { runLongEmrPipeline } from '../workspace/ai/longEmrPipeline';
import { hasRowOrSpanRecoveryEvidence, parseStepCReply } from '../workspace/ai/longEmrPipelineSupport';
import { callReviewAi } from '../workspace/ai/reviewAiCall';
import { buildParsedReview } from '../workspace/ai/reviewReplySpans';
import { buildPairEvalsForCase, strengthsCompatible } from '../workspace/pairEvaluation';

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

function aiPair(over: Partial<PairEval>): PairEval {
  return {
    id: 'ai_pair_synthetic', term: '발진', drug: '합성약 A', who: 'Certain (확실함)',
    kor: '0점 (Unlikely)', naranjo: '0점 (Doubtful)', ctcae: 'CTCAE G1', sae: '비중대',
    outcome: '회복됨', ...over,
  };
}

function span(id: string, rawExcerpt: string): EmrSpan {
  return {
    spanId: id, sourceId: 'src_synth', caseId: 'case_synth', seq: 1, nodeLevel: 1,
    docType: 'note', sectionKind: 'note', charStart: 0, charEnd: rawExcerpt.length,
    lineStart: 1, lineEnd: 1, rawExcerpt,
  };
}

function annotation(spanId: string, over: Partial<EmrSpanAnnotation> = {}): EmrSpanAnnotation {
  return {
    sourceId: 'src_synth', spanId, polarity: 'affirmed', temporality: 'current',
    adminStatus: 'administered', experiencer: 'patient', entities: [], riskSignals: [], ...over,
  };
}

function curation(spanId: string, pool: EmrCurationState['pool']): EmrCurationState {
  return {
    caseId: 'case_synth', sourceId: 'src_synth', spanId, pool, reasonCode: 'synthetic',
    reasonLabel: '합성', promotedBy: 'auto', updatedAt: '2026-12-17T00:00:00.000Z',
  };
}

function parsedReviewOutput(over: {
  adrRows?: AdrRow[];
  suspectRows?: SuspectRow[];
  pairEvals?: Array<{ term: string; drug: string }>;
  aiPairs?: Array<{
    term: string; drug: string; who?: string;
    korItems?: CausalityChecklistItem[]; naranjoItems?: CausalityChecklistItem[];
  }>;
}) {
  return {
    ok: true,
    mode: 'decomposed',
    rows: {
      adrRows: over.adrRows ?? [],
      suspectRows: over.suspectRows ?? [],
      concomRows: [],
      pairEvals: over.pairEvals ?? [],
    },
    violations: [],
    aiWho: '',
    aiPairs: over.aiPairs ?? [],
    opinion: '합성 검토의견입니다.',
  } as unknown as Parameters<typeof buildParsedReview>[0];
}

describe('PR #130 신규 소견 — 1. 희소 AI 체크리스트 위치 폴백 제거', () => {
  test('잠금으로 5~7번이 빠진 희소 배열의 8번 -1점을 5번 충돌로 오인하지 않는다', () => {
    const locked = [5, 6, 7].map((slot) => ({
      ...korChecklist()[slot - 1], state: 'na' as const, score: 0, note: '사용자 잠금', locked: true,
    }));
    const sanitized = sanitizeAndScoreAiChecklist(
      korChecklist({ 8: { state: 'no', score: -1, note: 'AI 특이검사 음성' } }),
      'kor',
      locked,
    );
    expect(sanitized?.aiAuthoredItems.map((item) => item.label)).toEqual([
      '1. 시간적 선후관계', '2. 감량 또는 중단', '3. 이상사례 과거력', '4. 병용약물', '8. 특이적인 검사',
    ]);
    expect(hasChecklistSelfContradiction('Probable (상당히 확실함)', sanitized?.aiAuthoredItems)).toBeNull();
    expect(hasChecklistSelfContradiction('Probable (상당히 확실함)', [
      korChecklist()[0], korChecklist()[1], korChecklist()[2],
      korChecklist({ 4: { state: 'no', score: -3, note: 'AI 단독 설명 가능' } })[3],
      korChecklist({ 8: { state: 'no', score: -1, note: 'AI 특이검사 음성' } })[7],
    ])).toContain('병용약물 단독 설명 가능(-3)');
    expect(hasChecklistSelfContradiction('Probable (상당히 확실함)', [
      korChecklist()[0], korChecklist()[1], korChecklist()[2],
      korChecklist()[3],
      korChecklist({ 8: { state: 'no', score: -1, note: 'AI 특이검사 음성' } })[7],
    ])).toBeNull();
  });
});

describe('PR #130 신규 소견 — 2. 부정 호전 outcome 정규화', () => {
  test('호전 없음·호전되지 않음·미호전을 회복되지 않음으로 정규화하고 양성 회복으로 보지 않는다', () => {
    const reply = '```adr-update\n' + JSON.stringify({
      adrRows: [
        { term: '합성 발진', outcome: '호전 없음' },
        { term: '합성 구역', outcome: '호전되지 않음' },
        { term: '합성 두통', outcome: '미호전' },
        { term: '합성 어지럼', outcome: '호전됨' },
      ],
      causality: { pairs: [{ term: '합성 발진', drug: '합성약 A', outcome: '호전 없음' }] },
    }) + '\n```';
    const parsed = parseAdrUpdateResponse(reply);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.data.adrRows?.map((row) => row.outcome)).toEqual([
      '회복되지 않음', '회복되지 않음', '회복되지 않음', '회복중',
    ]);
    expect(parsed.data.causality?.pairs?.[0].outcome).toBe('회복되지 않음');
    expect(isPositiveRecoveryOutcome(parsed.data.adrRows?.[0].outcome)).toBe(false);
    expect(isPositiveRecoveryOutcome(parsed.data.adrRows?.[3].outcome)).toBe(true);
  });
});

describe('PR #130 신규 소견 — 3. 사례 8번 잠금 소유 쌍 제한과 V5 동기화', () => {
  const baseCase = (): AdrCase => ({
    ...createBlankCase(),
    id: 'synth_edge_lock_scope',
    detail: '2026-07-01 합성약 A 10mg 투여 후 2026-07-02 발진이 발생하였고 투여중단 후 호전되었다.',
    adrRows: [adrRow({ term: '발진', startDate: '2026-07-02', outcome: '회복됨', sae: '비중대' })],
    suspectRows: [suspectRow({
      drug: '합성약 A 10mg', startDate: '2026-07-01', action: '투여중지', rechallenge: '재투여하지 않음',
    })],
  });
  const caseLocked = (): AdrCase => {
    const c = baseCase();
    return {
      ...c,
      evalSummary: {
        ...c.evalSummary,
        korItems: korChecklist({ 8: { state: 'ok', score: 3, note: '평가 모달 잠금', locked: true } }),
      },
    };
  };

  test('후보 쌍이 2건이면 사례 요약 8번 잠금을 어느 쌍에도 specificTestPositive로 전파하지 않는다', async () => {
    const multiCandidates = [
      aiPair({ term: '발진', drug: '합성약 A 10mg' }),
      aiPair({ term: '발진', drug: '합성약 B 20mg' }),
    ];
    const isolated = await buildPairEvalsForCase(caseLocked(), 'clinical', multiCandidates);
    const matched = isolated.find((pair) => pair.drug === '합성약 A 10mg');
    expect(matched?.who).not.toBe('Certain (확실함)');
    expect(matched?.gradeConflict).toContain('재투여 양성 또는 결정적 특이검사 미확인');

    const single = await buildPairEvalsForCase(caseLocked(), 'clinical', [
      aiPair({ term: '발진', drug: '합성약 A 10mg' }),
    ]);
    expect(single[0].who).toBe('Certain (확실함)');
    expect(single[0].gradeConflict).toBeUndefined();
  });

  test('단문 리뷰 V5는 단일 쌍에서만 사례 8번 잠금을 특이검사 근거로 인정한다', async () => {
    const raw = '2026-07-01 합성약 A 10mg 투여 시작. 2026-07-02 발진이 발생하였고 투여 중단 후 호전되었다.';
    const runReview = async (pairCount: 1 | 2) => {
      const adr = adrRow({ term: '발진', startDate: '2026-07-02', outcome: '회복됨', sae: '비중대' });
      const suspect = suspectRow({
        drug: '합성약 A 10mg', startDate: '2026-07-01', action: '투여중지', rechallenge: '재투여하지 않음',
      });
      const pairs = pairCount === 1
        ? [{ term: '발진', drug: '합성약 A 10mg', who: 'Certain (확실함)' }]
        : [
            { term: '발진', drug: '합성약 A 10mg', who: 'Certain (확실함)' },
            { term: '발진', drug: '합성약 B 20mg', who: 'Certain (확실함)' },
          ];
      const reply = '```adr-update\n' + JSON.stringify({
        adrRows: [adr],
        suspectRows: [suspect],
        concomRows: [],
        opinion: '합성 발진은 투여 중단 후 호전되어 Certain으로 판단합니다.',
        causality: { who: 'Certain (확실함)', pairs },
      }) + '\n```';
      const parsed = parseAdrUpdateResponse(reply);
      expect(parsed.ok).toBe(true);
      const working: AdrCase = {
        ...caseLocked(),
        id: `synth_edge_v5_${pairCount}`,
        isBlank: false,
        rawEmr: raw,
        detail: raw,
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
    const certainErrors = (result: Awaited<ReturnType<typeof runReview>>) =>
      (result.verification?.violations ?? []).filter(
        (item) => item.code === 'V5' && item.message.includes('특이검사가 확인되지 않았는데 Certain입니다'),
      );
    expect(certainErrors(await runReview(1))).toHaveLength(0);
    expect(certainErrors(await runReview(2)).length).toBeGreaterThan(0);
  });
});

describe('PR #130 신규 소견 — 4. 축약 약명 AI 쌍 1:1 매칭', () => {
  const item: CausalityChecklistItem = {
    label: '1. 시간적 선후관계', state: 'ok', score: 3, note: '투여 후 발현',
  };
  const outputWith = (drugs: string[], aiPairs: Array<{ term: string; drug: string; korItems?: CausalityChecklistItem[] }>) =>
    parsedReviewOutput({
      adrRows: [adrRow({ term: '발진' })],
      suspectRows: drugs.map((drug) => suspectRow({ drug })),
      pairEvals: drugs.map((drug) => ({ term: '발진', drug })),
      aiPairs: aiPairs.map((pair) => ({ ...pair, who: 'Probable (상당히 확실함)' })),
    });

  test('같은 이상반응의 여러 용량 쌍에는 축약 약명 AI 체크리스트를 복사하지 않는다', () => {
    const parsed = buildParsedReview(outputWith(
      ['합성약 A 50mg', '합성약 A 100mg'],
      [{ term: '발진', drug: '합성약 A', korItems: [item] }],
    ));
    expect(parsed?.ok).toBe(true);
    if (!parsed?.ok) return;
    const pairs = parsed.data.causality?.pairs ?? [];
    expect(pairs).toHaveLength(2);
    for (const pair of pairs) {
      expect(pair.korItems).toBeUndefined();
      expect(pair.who).toBe('미평가');
    }
  });

  test('대응하는 기존 쌍이 정확히 1건이고 함량이 호환될 때만 축약 약명 AI 쌍을 병합한다', () => {
    const parsed = buildParsedReview(outputWith(
      ['합성약 A 50mg'],
      [{ term: '발진', drug: '합성약 A', korItems: [item] }],
    ));
    expect(parsed?.ok).toBe(true);
    if (!parsed?.ok) return;
    const pairs = parsed.data.causality?.pairs ?? [];
    expect(pairs).toHaveLength(1);
    expect(pairs[0]).toMatchObject({ drug: '합성약 A 50mg', who: 'Probable (상당히 확실함)' });
    expect(pairs[0].korItems).toHaveLength(1);

    const incompatible = buildParsedReview(outputWith(
      ['합성약 A 50mg'],
      [{ term: '발진', drug: '합성약 A 100mg', korItems: [item] }],
    ));
    expect(incompatible?.ok).toBe(true);
    if (!incompatible?.ok) return;
    const incompatiblePairs = incompatible.data.causality?.pairs ?? [];
    expect(incompatiblePairs).toHaveLength(1);
    expect(incompatiblePairs[0].korItems).toBeUndefined();
    expect(strengthsCompatible('합성약 A 50mg', '합성약 A 100mg')).toBe(false);
    expect(strengthsCompatible('합성약 A 50mg', '합성약 A')).toBe(true);
  });

  test('유일 매칭 쌍이 현재 base와 다르면 축약 AI 쌍을 다른 약물 쌍으로 복사하지 않는다', () => {
    const parsed = buildParsedReview(outputWith(
      ['합성약 A', '합성약 B'],
      [{ term: '발진', drug: '합성약 A', korItems: [item] }],
    ));
    expect(parsed?.ok).toBe(true);
    if (!parsed?.ok) return;
    const pairs = parsed.data.causality?.pairs ?? [];
    const a = pairs.find((pair) => pair.drug === '합성약 A');
    const b = pairs.find((pair) => pair.drug === '합성약 B');
    expect(a?.korItems).toHaveLength(1);
    expect(a?.who).toBe('Probable (상당히 확실함)');
    expect(b?.korItems).toBeUndefined();
    expect(b?.who).not.toBe('Probable (상당히 확실함)');
  });

  test('병합되지 않은 유효 AI 쌍은 별도 쌍으로 보존하고 모호한 축약 쌍은 추가하지 않는다', () => {
    const parsed = buildParsedReview(outputWith(
      ['합성약 A', '합성약 B'],
      [
        { term: '발진', drug: '합성약 A (성분명)', korItems: [item] },
        { term: '발진', drug: '합성약 B', korItems: [item] },
      ],
    ));
    expect(parsed?.ok).toBe(true);
    if (!parsed?.ok) return;
    const pairs = parsed.data.causality?.pairs ?? [];
    expect(pairs).toHaveLength(3);
    const preserved = pairs.find((pair) => pair.drug === '합성약 A (성분명)');
    expect(preserved?.who).toBe('Probable (상당히 확실함)');
    expect(preserved?.korItems).toHaveLength(1);
    expect(pairs.find((pair) => pair.drug === '합성약 B')?.korItems).toHaveLength(1);
  });
});

describe('PR #130 신규 소견 — 5. 상대 날짜 회복 기록 보존', () => {
  test('N일·N주 전 현재 사건의 회복 기록은 유지하고 수년 전 과거력은 제외한다', () => {
    expect(hasExplicitRecoveryEvidence('3일 전 발생한 발진이 중단 후 호전됨')).toBe(true);
    expect(hasExplicitRecoveryEvidence('3일 전 발진 소실')).toBe(true);
    expect(hasExplicitRecoveryEvidence('2주 전 시작된 발진이 호전됨')).toBe(true);
    expect(hasExplicitRecoveryEvidence('2년 전 손목 통증은 회복됨')).toBe(false);
    expect(hasExplicitRecoveryEvidence('과거력: 발진 회복됨')).toBe(false);
    expect(hasExplicitRecoveryEvidence('수술 후 회복실 경유')).toBe(false);
  });
});

describe('PR #130 신규 소견 — 6. Step C 부분 수리 응답 병합', () => {
  test('부분 수리 응답이 일부 쌍·필드만 반환해도 이전 쌍과 생략 필드를 보존한다', () => {
    const priorItems = korChecklist();
    const previousPairs = [
      {
        term: '발진', drug: '합성약 A', who: 'Probable (상당히 확실함)',
        kor: '9점 (Probable)', naranjo: '7점 (Probable)', korItems: priorItems,
      },
      {
        term: '구역', drug: '합성약 B', who: 'Possible (가능함)',
        kor: '3점 (Possible)', naranjo: '3점 (Possible)', korItems: priorItems,
      },
    ];
    const reply = JSON.stringify({
      opinion: '수리 의견',
      causality: {
        who: 'Possible (가능함)',
        pairs: [
          { term: ' 발진 ', drug: '합성약  A', who: 'Possible (가능함)' },
          { term: '두통', drug: '합성약 C', who: 'Possible (가능함)' },
        ],
      },
    });
    const merged = parseStepCReply(reply, previousPairs);
    expect(merged.aiPairs).toHaveLength(3);
    expect(merged.aiPairs[0]).toMatchObject({
      term: '발진', drug: '합성약  A', who: 'Possible (가능함)',
      kor: '9점 (Probable)', naranjo: '7점 (Probable)',
    });
    expect(merged.aiPairs[0].korItems).toHaveLength(8);
    expect(merged.aiPairs[1]).toMatchObject({
      term: '구역', drug: '합성약 B', who: 'Possible (가능함)',
      kor: '3점 (Possible)', naranjo: '3점 (Possible)',
    });
    expect(merged.aiPairs[1].korItems).toHaveLength(8);
    expect(merged.aiPairs[2]).toMatchObject({ term: '두통', drug: '합성약 C', who: 'Possible (가능함)' });
    expect(parseStepCReply(reply).aiPairs).toHaveLength(2);
  });

  test('부분 수리 응답의 축약 약명은 이전의 유일 일치 쌍에 병합한다', () => {
    const previousPairs = [{
      term: '발진', drug: '합성약 A 10mg', who: 'Probable (상당히 확실함)',
      kor: '9점 (Probable)', korItems: korChecklist(),
    }];
    const reply = JSON.stringify({
      opinion: '수리 의견',
      causality: { who: 'Possible (가능함)', pairs: [{ term: '발진', drug: '합성약 A', who: 'Possible (가능함)' }] },
    });
    const merged = parseStepCReply(reply, previousPairs);
    expect(merged.aiPairs).toHaveLength(1);
    expect(merged.aiPairs[0]).toMatchObject({
      term: '발진', drug: '합성약 A 10mg', who: 'Possible (가능함)', kor: '9점 (Probable)',
    });
    expect(merged.aiPairs[0].korItems).toHaveLength(8);
    const ambiguous = parseStepCReply(reply, [
      previousPairs[0],
      { ...previousPairs[0], drug: '합성약 A 100mg' },
    ]);
    expect(ambiguous.aiPairs).toHaveLength(3);
  });
});

describe('PR #130 신규 소견 — 7. 별도 활성/플래그 회복 스팬 확인', () => {
  const onset = span('S1', '2026-01-02 발진 발생');
  const linkedRow = (term = '발진') => adrRow({
    term, outcome: '모름', evidenceSpans: [{ spanId: 'S1' }],
  });

  test('발생 스팬만 인용해도 같은 이상반응의 별도 활성/플래그 회복 스팬을 찾는다', () => {
    const named = span('S2', '2026-01-03 발진은 중단 후 호전 중');
    expect(hasRowOrSpanRecoveryEvidence({
      adrRows: [linkedRow()],
      spans: [onset, named],
      annotations: [annotation('S1'), annotation('S2')],
      curation: [curation('S1', 'active'), curation('S2', 'flagged')],
    })).toBe(true);
    const subjectless = span('S2', '중단 후 호전되었다');
    expect(hasRowOrSpanRecoveryEvidence({
      adrRows: [linkedRow()],
      spans: [onset, subjectless],
      annotations: [annotation('S1'), annotation('S2')],
      curation: [curation('S1', 'active'), curation('S2', 'active')],
    })).toBe(true);
  });

  test('과거력·부정·예정·미투약·접힘 스팬과 다른 이상반응 회복은 제외한다', () => {
    const recovery = span('S2', '2026-01-03 발진은 호전 중');
    for (const [ann, pool] of [
      [annotation('S2', { temporality: 'historical' }), 'active'],
      [annotation('S2', { polarity: 'negated' }), 'active'],
      [annotation('S2', { temporality: 'scheduled_future' }), 'active'],
      [annotation('S2', { adminStatus: 'not_administered' }), 'active'],
      [annotation('S2'), 'folded'],
    ] as const) {
      expect(hasRowOrSpanRecoveryEvidence({
        adrRows: [linkedRow()],
        spans: [onset, recovery],
        annotations: [annotation('S1'), ann],
        curation: [curation('S1', 'active'), curation('S2', pool)],
      })).toBe(false);
    }
    const otherSymptom = span('S2', '구역은 회복됨');
    expect(hasRowOrSpanRecoveryEvidence({
      adrRows: [linkedRow()],
      spans: [onset, otherSymptom],
      annotations: [annotation('S1'), annotation('S2')],
      curation: [curation('S1', 'active'), curation('S2', 'active')],
    })).toBe(false);
    const multiple = hasRowOrSpanRecoveryEvidence({
      adrRows: [linkedRow('발진'), linkedRow('구역')],
      spans: [onset, span('S2', '두통은 호전됨')],
      annotations: [annotation('S1'), annotation('S2')],
      curation: [curation('S1', 'active'), curation('S2', 'active')],
    });
    expect(multiple).toBe(false);
    const matchedOther = hasRowOrSpanRecoveryEvidence({
      adrRows: [linkedRow('발진'), linkedRow('구역')],
      spans: [onset, span('S2', '구역은 호전됨')],
      annotations: [annotation('S1'), annotation('S2')],
      curation: [curation('S1', 'active'), curation('S2', 'active')],
    });
    expect(matchedOther).toBe(true);
  });

  test('절 단위 회복 주어를 대조해 타 증상·영문 주어를 차단하고 회복실 내 소실은 허용한다', () => {
    const evidence = (text: string) => hasRowOrSpanRecoveryEvidence({
      adrRows: [linkedRow()],
      spans: [onset, span('S2', text)],
      annotations: [annotation('S1'), annotation('S2')],
      curation: [curation('S1', 'active'), curation('S2', 'active')],
    });
    expect(evidence('발진 지속, 구역은 회복됨')).toBe(false);
    expect(evidence('구역이 호전됨')).toBe(false);
    expect(evidence('Nausea resolved')).toBe(false);
    expect(evidence('발진 호전됨')).toBe(true);
    expect(evidence('중단 후 호전됨')).toBe(true);
    expect(hasExplicitRecoveryEvidence('회복실에서 발진이 소실됨')).toBe(true);
    expect(hasExplicitRecoveryEvidence('수술 후 회복실 경유')).toBe(false);
  });
});

describe('PR #130 마감 소견 — 장문 V5 특이검사 잠금 전달', () => {
  test('장문 파이프라인 V5에도 단일 쌍 사례 8번 잠금을 전달한다', async () => {
    const raw = '2026-07-01 합성약 A 10mg 투여 시작. 2026-07-02 발진이 발생하였고 투여 중단 후 호전되었다.';
    const doc = indexEmrLocal(raw, 'synth_long_v5_lock', { referenceDate: '2026-12-16' });
    const evidenceSpan = doc.spans[0];
    const quote = evidenceSpan.rawExcerpt.trim().slice(0, 8);
    const rows = {
      adrRows: [adrRow({ term: '발진', startDate: '2026-07-02', outcome: '회복중', sae: '비중대', evidenceSpans: [{ spanId: evidenceSpan.spanId, quote }] })],
      suspectRows: [suspectRow({ drug: '합성약 A 10mg', startDate: '2026-07-01', action: '투여중지', rechallenge: '재투여하지 않음', evidenceSpans: [{ spanId: evidenceSpan.spanId, quote }] })],
      concomRows: [],
    };
    const run = (lockedKorItems?: CausalityChecklistItem[]) => runLongEmrPipeline({
      rawEmr: raw, caseId: 'synth_long_v5_lock', reportConfig: DEFAULT_REPORT_CONFIG, doc,
      facts: {
        temporalOk: true, temporalState: 'plausible_dated', dechallengeImproved: true,
        priorExposureAdr: null, concomCanExplain: null, nonDrugExplain: null, labelStatus: 'unknown',
        rechallengeRecurred: null, specificTestPositive: null, placeboRecurred: null,
        toxicLevelDetected: null, doseDependent: null, objectiveEvidence: false, delayedAfterStop: false,
        firstDoseIrr: false, ctcaeGrade: 0, saeHospitalization: false, saeMedicallyImportant: false,
      },
      ruleEval: { who: 'Conditional (평가곤란)' },
      lockedKorItems,
      callAi: async (_prompt, meta) => meta.stage === 'extract'
        ? JSON.stringify(rows)
        : JSON.stringify({ opinion: '발진은 투여 중단 후 호전되었으며 Certain으로 판단합니다.', causality: { who: 'Certain (확실함)' } }),
    });
    const certainMissing = (output: Awaited<ReturnType<typeof runLongEmrPipeline>>) =>
      output.violations.filter((item) => item.code === 'V5' && item.message.includes('특이검사가 확인되지 않았는데 Certain입니다'));
    const lock = korChecklist({ 8: { state: 'ok', score: 3, note: '사례 요약 잠금', locked: true } });
    expect(certainMissing(await run(lock))).toHaveLength(0);
    expect(certainMissing(await run()).length).toBeGreaterThan(0);
  });
});
