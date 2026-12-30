import { describe, expect, test } from 'vitest';
import { createBlankCase, DEFAULT_REPORT_CONFIG } from '../data/seedCases';
import { parseAdrUpdateResponse } from '../domain/adrUpdate';
import { KOR_CHECKLIST_LABELS, NARANJO_CHECKLIST_LABELS } from '../domain/causalityScoring';
import { callReviewAi, type ReviewAiCallOptions } from '../workspace/ai/reviewAiCall';
import {
  applyReviewCausalityGuardrails,
  KEPT_EXISTING_OPINION_NOTICE,
  MISSING_AI_OPINION_NOTICE,
} from '../workspace/ai/reviewCausalityGuard';
import { finalizeReviewPostCausality } from '../workspace/ai/reviewPostProcess';
import { applyCaseCausalityFromFacts } from '../workspace/caseCausality';
import { applyParsedReview, formatReviewOutcomeSummary } from '../workspace/reviewResult';
import { FAST_PATH_MAX_CHARS } from '../utils/promptStages';

const fullItems = (labels: readonly string[], scores: Record<number, number> = {}) =>
  labels.map((label, idx) => ({
    label,
    state: (scores[idx + 1] ?? 0) > 0 ? ('ok' as const) : ('na' as const),
    score: scores[idx + 1] ?? 0,
    note: '합성 근거',
  }));

function classifyPrompt(prompt: string): string {
  if (prompt.includes('"timeline"')) return 'map';
  if (prompt.includes('당신은 임상약물감시 추출기다')) return 'stepA';
  if (prompt.includes('당신은 ADR 보고서 검토의견 합성기다')) {
    return prompt.includes('[형식 재요청]') ? 'stepC_retry' : 'stepC';
  }
  if (prompt.includes('앞에서 같은 기록을 평가한 답')) return 'recheck';
  if (prompt.includes('바뀌었다. 다시 평가한 근거')) return 'opinionFix';
  return 'single';
}

/**
 * 실제 `useReviewWorkflow.ts`의 opinionError·preserveOpinion·applyCaseCausalityFromFacts 생략 조건을 동일하게 재현한다.
 */
async function runWorkflowCore(source: string, existingOpinion: string, ask: (prompt: string, callIndex: number, step: string) => string) {
  const working = {
    ...createBlankCase(),
    id: 'dedup_test',
    isBlank: false,
    detail: source,
    rawEmr: source,
    opinion: existingOpinion,
  };
  const callLog: string[] = [];
  const send = async (req: { userPrompt: string }) => {
    const step = classifyPrompt(req.userPrompt);
    const idx = callLog.length;
    callLog.push(step);
    return {
      ok: true as const,
      data: { reply: ask(req.userPrompt, idx, step), providerUsed: 'mock', modelUsed: 'mock', phiMasked: false },
    };
  };
  const ai = await callReviewAi({
    working,
    userPrompt: '리뷰해줘',
    reportConfig: DEFAULT_REPORT_CONFIG,
    caseRules: [],
    policy: 'clinical',
    skipLiterature: true,
    userRefs: [],
    pathBCases: [],
    evidence: [],
    confirmedAnswers: [],
    llmConfig: { provider: 'openAiApi', model: 'mock', reasoningEffort: 'auto' },
    providerStatuses: [],
    signal: new AbortController().signal,
    reportProgress: () => undefined,
    onAttempt: () => undefined,
    prepareChatSession: async () => ({ send }),
    callAiWithAdrJsonRetry: async (req: { userPrompt: string }) => {
      const live = await send(req);
      return { live, parsed: parseAdrUpdateResponse(live.data.reply), session: { send } };
    },
  } as unknown as ReviewAiCallOptions);

  const aiOpinionError = ai.opinionError ?? '';
  const warnings = new Set<string>();
  if (aiOpinionError) {
    warnings.add(`검토의견 생성 실패로 검증된 표와 기존 의견·평가만 유지했습니다: ${aiOpinionError}`);
  }
  const applied = applyParsedReview({
    working,
    parsed: ai.parsed as Extract<NonNullable<typeof ai.parsed>, { ok: true }>,
    sourceDetail: working.detail,
    sourceRawEmr: working.rawEmr,
    reportProgress: () => undefined,
    preserveOpinion: Boolean(aiOpinionError),
  });
  applied.guardrailWarnings.forEach((warning) => warnings.add(warning));
  let afterRules = applied.working;
  let aiPairsBeforeRules: NonNullable<typeof afterRules.evalSummary.pairEvals> = [];
  if (!aiOpinionError) {
    aiPairsBeforeRules = applied.hasNewAiPairs ? applied.working.evalSummary.pairEvals || [] : [];
    afterRules = await applyCaseCausalityFromFacts(applied.working, 'clinical', DEFAULT_REPORT_CONFIG, undefined, {
      recomputePairs: !applied.hasNewAiPairs,
      newAiReview: true,
      ...(applied.aiCaseWho ? { aiCaseWho: applied.aiCaseWho } : {}),
    });
  }
  const post = finalizeReviewPostCausality({
    working: afterRules,
    aiPairsBeforeRules,
    guardrailWarnings: warnings,
    newAiReview: true,
    opinionMissing: !applied.hasIncomingOpinion,
    aiFormatError: false,
    aiOfflinePreview: false,
    aiConnError: '',
    aiOpinionError,
    aiCaseWho: applied.aiCaseWho,
    recheckEvents: applied.recheckEvents,
    reportConfig: DEFAULT_REPORT_CONFIG,
    caseRules: [],
    policy: 'clinical',
  });
  const formatted = formatReviewOutcomeSummary({
    finalCase: post.working,
    reportConfig: DEFAULT_REPORT_CONFIG,
    changedCount: applied.changedCount + post.changedCountDelta,
    failedTargets: [],
    skipLiterature: true,
    guardrailWarnings: warnings,
    truncationNotice: null,
  });
  return {
    callLog,
    aiOpinionError,
    warnings: Array.from(warnings),
    formatted,
    finalCase: post.working,
    conflicts: post.conflicts,
  };
}

describe('A3. 단문·장문 중복 안내 및 의견 보존 경로 검증', () => {
  const shortSource = '2026-01-05 합성약 A 10mg 투여 후 2026-01-07 설사 발생. 중단 후 경과 미상.';
  const longSource = `${'2025-01-01 외래 정기 방문. 특이 소견 없음.\n\n'.repeat(Math.ceil((FAST_PATH_MAX_CHARS + 120) / 28))}\n\n${shortSource}`;
  const recheckPair = {
    term: '설사',
    drug: '합성약 A',
    who: 'Probable (상당히 확실함)',
    sae: '비중대',
    korItems: fullItems(KOR_CHECKLIST_LABELS, { 1: 3, 4: 2, 5: 1 }),
    naranjoItems: fullItems(NARANJO_CHECKLIST_LABELS, { 2: 2 }),
  };

  const makeLongTableReply = (prompt: string) => {
    const spanId = prompt.match(/\[(S\d{4})\][^\n]*합성약 A 10mg/)?.[1] ?? 'S0001';
    return JSON.stringify({
      adrRows: [{ term: '설사', startDate: '2026-01-07', outcome: '알 수 없음', sae: '비중대', evidenceSpans: [{ spanId, quote: '설사 발생' }] }],
      drugRows: [{ drug: '합성약 A', role: 'suspect', startDate: '2026-01-05', action: '투여중지', evidenceSpans: [{ spanId, quote: '합성약 A 10mg' }] }],
      pairEvals: [{ term: '설사', drug: '합성약 A' }],
    });
  };

  test('1. 단문: 기존 의견 존재 + 새 의견 공란 + 등급 하향 → 통합 안내 1건만 표시', async () => {
    const existing = '기존 저장 의견(WHO-UMC Probable).';
    const res = await runWorkflowCore(shortSource, existing, (_prompt, _idx, step) => {
      if (step === 'recheck') return '{"check":"중단 후 경과 미상","who":"Possible"}';
      return `\`\`\`adr-update\n${JSON.stringify({
        adrRows: [{ term: '설사', startDate: '2026-01-07', outcome: '알 수 없음', sae: '비중대' }],
        suspectRows: [{ drug: '합성약 A', startDate: '2026-01-05', action: '투여중지' }],
        concomRows: [],
        opinion: '',
        causality: { who: 'Probable (상당히 확실함)', pairs: [recheckPair] },
      })}\n\`\`\``;
    });
    // 단문 의견 복구를 제외했으므로 추가 호출 없이 기존 의견과 통합 안내 1건을 그대로 유지한다.
    expect(res.callLog).toEqual(['single', 'recheck']);
    expect(res.finalCase.evalSummary.who).toBe('Possible');
    expect(res.finalCase.opinion).toBe(existing);
    expect(res.warnings).toHaveLength(1);
    expect(res.warnings[0]).toContain('Probable → Possible');
    expect(res.warnings[0]).toContain('기존 검토의견을 유지');
    expect(res.warnings).not.toContain(KEPT_EXISTING_OPINION_NOTICE);
    expect(res.formatted.toastMessage).toContain('원문 근거 확인 1건');
  });

  test('2. 장문: 최초 Step C 의견 공란 → 재요청 성공 → 새 의견·표 반영 및 실패 경고 없음', async () => {
    const recoveredOpinion = '합성약 A 투여 후 설사가 발생하여 WHO-UMC Possible로 평가한다.';
    const res = await runWorkflowCore(longSource, '기존 저장 의견.', (prompt, _idx, step) => {
      if (step === 'map') return JSON.stringify({ timeline: [{ time: '2026-01-07', event: '설사', quote: '설사 발생' }] });
      if (step === 'stepA') return makeLongTableReply(prompt);
      if (step === 'stepC') return JSON.stringify({ opinion: '', who: 'Possible (가능함)', pairs: [{ ...recheckPair, who: 'Possible (가능함)' }] });
      if (step === 'stepC_retry') return JSON.stringify({ opinion: recoveredOpinion, who: 'Possible (가능함)', pairs: [{ ...recheckPair, who: 'Possible (가능함)' }] });
      throw new Error(`unexpected step: ${step}`);
    });
    expect(res.callLog).toEqual(['map', 'stepA', 'stepC', 'stepC_retry']);
    expect(res.aiOpinionError).toBe('');
    expect(res.finalCase.evalSummary.who).toBe('Possible (가능함)');
    expect(res.finalCase.opinion).toBe(recoveredOpinion);
    expect(res.finalCase.adrRows).toHaveLength(1);
    expect(res.warnings).toEqual([]);
  });

  test('3. 장문: 최초 Step C 의견 공란 → 재요청 실패 → 재확인 없이 반환·표 반영·기존 의견 보존', async () => {
    const existing = '기존 저장 의견(보존 대상).';
    const res = await runWorkflowCore(longSource, existing, (prompt, _idx, step) => {
      if (step === 'map') return JSON.stringify({ timeline: [{ time: '2026-01-07', event: '설사', quote: '설사 발생' }] });
      if (step === 'stepA') return makeLongTableReply(prompt);
      if (step === 'stepC' || step === 'stepC_retry') return JSON.stringify({ opinion: '', who: 'Probable (상당히 확실함)', pairs: [recheckPair] });
      throw new Error(`unexpected step: ${step}`);
    });
    // 두 번 모두 빈 의견이면 등급 재확인 전에 반환하므로 recheck 호출은 정확히 0회여야 한다.
    expect(res.callLog).toEqual(['map', 'stepA', 'stepC', 'stepC_retry']);
    expect(res.callLog.filter((s) => s === 'recheck')).toHaveLength(0);
    expect(res.aiOpinionError).toBe('AI 답에 검토의견이 없습니다.');
    expect(res.finalCase.adrRows).toHaveLength(1);
    expect(res.finalCase.suspectRows).toHaveLength(1);
    expect(res.finalCase.opinion).toBe(existing);
    expect(res.warnings).toEqual([`검토의견 생성 실패로 검증된 표와 기존 의견·평가만 유지했습니다: ${res.aiOpinionError}`]);
    expect(res.warnings).not.toContain(KEPT_EXISTING_OPINION_NOTICE);
    expect(res.formatted.toastMessage).toContain('원문 근거 확인 1건');
  });

  test('4. 장문: 정상 의견 생성 → 등급 하향 → 안전한 등급 표기 수정 성공', async () => {
    const firstOpinion = '합성약 A 설사는 WHO-UMC Probable로 평가한다.';
    const fixedOpinion = '합성약 A 설사는 WHO-UMC Possible로 평가한다.';
    const res = await runWorkflowCore(longSource, '기존 저장 의견.', (prompt, _idx, step) => {
      if (step === 'map') return JSON.stringify({ timeline: [{ time: '2026-01-07', event: '설사', quote: '설사 발생' }] });
      if (step === 'stepA') return makeLongTableReply(prompt);
      if (step === 'stepC') return JSON.stringify({ opinion: firstOpinion, who: 'Probable (상당히 확실함)', pairs: [recheckPair] });
      if (step === 'recheck') return '{"check":"중단 후 경과 미상","who":"Possible"}';
      if (step === 'opinionFix') return JSON.stringify({ sentences: [{ before: firstOpinion, after: fixedOpinion }] });
      throw new Error(`unexpected step: ${step}`);
    });
    expect(res.callLog).toEqual(['map', 'stepA', 'stepC', 'recheck', 'opinionFix']);
    expect(res.finalCase.evalSummary.who).toBe('Possible');
    expect(res.finalCase.opinion).toBe(fixedOpinion);
    expect(res.warnings).toEqual([]);
  });

  test('5. 장문: 정상 의견 생성 → 등급 하향 → 위험한 수정 거절 시 원문 보존 및 통합 확인 안내 1건', async () => {
    const firstOpinion = '합성약 A 투여 후 설사가 발생하여 WHO-UMC Probable로 평가한다.';
    const unsafeAfter = '합성약 A 미투여 후 설사가 발생하여 WHO-UMC Possible로 평가한다.';
    const res = await runWorkflowCore(longSource, '기존 저장 의견.', (prompt, _idx, step) => {
      if (step === 'map') return JSON.stringify({ timeline: [{ time: '2026-01-07', event: '설사', quote: '설사 발생' }] });
      if (step === 'stepA') return makeLongTableReply(prompt);
      if (step === 'stepC') return JSON.stringify({ opinion: firstOpinion, who: 'Probable (상당히 확실함)', pairs: [recheckPair] });
      if (step === 'recheck') return '{"check":"중단 후 경과 미상","who":"Possible"}';
      if (step === 'opinionFix') return JSON.stringify({ sentences: [{ before: firstOpinion, after: unsafeAfter }] });
      throw new Error(`unexpected step: ${step}`);
    });
    expect(res.callLog).toEqual(['map', 'stepA', 'stepC', 'recheck', 'opinionFix']);
    expect(res.finalCase.evalSummary.who).toBe('Possible');
    expect(res.finalCase.opinion).toBe(firstOpinion);
    expect(res.warnings).toHaveLength(1);
    expect(res.warnings[0]).toContain('Probable → Possible');
    expect(res.warnings[0]).toContain('자동 수정이 완료되지 않았거나 일부 문장이 보존되었습니다');
    expect(res.conflicts.some((c) => c.field === 'who' && c.drug === '합성약 A')).toBe(true);
    expect(res.formatted.toastMessage).toContain('원문 근거 확인 1건');
  });

  test('등급 하향이 없는 빈 새 AI 의견(기존 의견 있음)은 KEPT_EXISTING_OPINION_NOTICE를 1건 유지한다', async () => {
    const res = await runWorkflowCore(shortSource, '기존 저장 의견.', () => (
      `\`\`\`adr-update\n${JSON.stringify({
        adrRows: [{ term: '설사', startDate: '2026-01-07', outcome: '알 수 없음', sae: '비중대' }],
        suspectRows: [{ drug: '합성약 A', startDate: '2026-01-05', action: '투여중지' }],
        concomRows: [],
        opinion: '',
        causality: { who: 'Possible', pairs: [{ ...recheckPair, who: 'Possible' }] },
      })}\n\`\`\``
    ));
    expect(res.warnings).toEqual([KEPT_EXISTING_OPINION_NOTICE]);
  });

  test('기존 의견이 없는 빈 새 AI 의견은 MISSING_AI_OPINION_NOTICE를 1건 유지한다', async () => {
    const res = await runWorkflowCore(shortSource, '', (_prompt, _idx, step) => {
      if (step === 'recheck') return '{"check":"중단 후 경과 미상","who":"Possible"}';
      return `\`\`\`adr-update\n${JSON.stringify({
        adrRows: [{ term: '설사', startDate: '2026-01-07', outcome: '알 수 없음', sae: '비중대' }],
        suspectRows: [{ drug: '합성약 A', startDate: '2026-01-05', action: '투여중지' }],
        concomRows: [],
        opinion: '',
        causality: { who: 'Probable (상당히 확실함)', pairs: [recheckPair] },
      })}\n\`\`\``;
    });
    expect(res.callLog).toEqual(['single', 'recheck']);
    expect(res.warnings).toEqual([MISSING_AI_OPINION_NOTICE]);
  });

  test('단문 의견 공란 + 직접 편집한 기존 의견(customOpinionEdited=true)은 추가 호출 없이 기존 의견을 보존한다', async () => {
    const manual = '사용자가 직접 작성한 검토의견이다.';
    const working = {
      ...createBlankCase(),
      id: 'manual_blank_test',
      isBlank: false,
      detail: shortSource,
      rawEmr: shortSource,
      opinion: manual,
      customOpinionEdited: true,
    };
    const callLog: string[] = [];
    const send = async (req: { userPrompt: string }) => {
      callLog.push(classifyPrompt(req.userPrompt));
      return {
        ok: true as const,
        data: {
          reply: `\`\`\`adr-update\n${JSON.stringify({
            adrRows: [{ term: '설사', startDate: '2026-01-07', outcome: '알 수 없음', sae: '비중대' }],
            suspectRows: [{ drug: '합성약 A', startDate: '2026-01-05', action: '투여중지' }],
            concomRows: [],
            opinion: '',
            causality: { who: 'Possible', pairs: [{ ...recheckPair, who: 'Possible' }] },
          })}\n\`\`\``,
          providerUsed: 'mock',
          modelUsed: 'mock',
          phiMasked: false,
        },
      };
    };
    const ai = await callReviewAi({
      working,
      userPrompt: '리뷰해줘',
      reportConfig: DEFAULT_REPORT_CONFIG,
      caseRules: [],
      policy: 'clinical',
      skipLiterature: true,
      userRefs: [],
      pathBCases: [],
      evidence: [],
      confirmedAnswers: [],
      llmConfig: { provider: 'openAiApi', model: 'mock', reasoningEffort: 'auto' },
      providerStatuses: [],
      signal: new AbortController().signal,
      reportProgress: () => undefined,
      onAttempt: () => undefined,
      prepareChatSession: async () => ({ send }),
      callAiWithAdrJsonRetry: async (req: { userPrompt: string }) => {
        const live = await send(req);
        return { live, parsed: parseAdrUpdateResponse(live.data.reply), session: { send } };
      },
    } as unknown as ReviewAiCallOptions);
    const applied = applyParsedReview({
      working,
      parsed: ai.parsed as Extract<NonNullable<typeof ai.parsed>, { ok: true }>,
      sourceDetail: working.detail,
      sourceRawEmr: working.rawEmr,
      reportProgress: () => undefined,
    });
    const warnings = new Set<string>(applied.guardrailWarnings);
    const post = finalizeReviewPostCausality({
      working: applied.working,
      aiPairsBeforeRules: applied.working.evalSummary.pairEvals || [],
      guardrailWarnings: warnings,
      newAiReview: true,
      opinionMissing: !applied.hasIncomingOpinion,
      aiFormatError: false,
      aiOfflinePreview: false,
      aiConnError: '',
      aiOpinionError: '',
      aiCaseWho: applied.aiCaseWho,
      recheckEvents: applied.recheckEvents,
      reportConfig: DEFAULT_REPORT_CONFIG,
      caseRules: [],
      policy: 'clinical',
    });
    expect(callLog).toEqual(['single']);
    expect(post.working.opinion).toBe(manual);
    expect(post.working.adrRows).toHaveLength(1);
    expect(Array.from(warnings)).toEqual([KEPT_EXISTING_OPINION_NOTICE]);
  });

  test('6. 서로 다른 약물·이상반응 쌍의 안내와 7. WHO·한국형·Naranjo 충돌은 독립적으로 보존된다', () => {
    const base = createBlankCase();
    const working = {
      ...base,
      opinion: '합성약 A에 의한 발진은 WHO-UMC Probable이며 한국형 6점, Naranjo 7점으로 평가한다. 합성약 B에 의한 설사는 WHO-UMC Probable로 평가한다.',
      evalSummary: {
        ...base.evalSummary,
        who: 'Possible',
        kor: '3점 (Possible)',
        naranjo: '2점 (Possible)',
        pairEvals: [
          { id: 'p1', drug: '합성약 A', term: '발진', who: 'Possible', kor: '3점 (Possible)', naranjo: '2점 (Possible)', ctcae: '미평가', sae: '', outcome: '' },
          { id: 'p2', drug: '합성약 B', term: '설사', who: 'Unlikely', kor: '미평가', naranjo: '미평가', ctcae: '미평가', sae: '', outcome: '' },
        ],
      },
    };
    const recheckMsg = '등급이 변경되었습니다(합성약 A — 발진: Probable → Possible). 자동 수정이 완료되지 않았습니다.';
    const warnings = new Set<string>([recheckMsg]);
    const guarded = applyReviewCausalityGuardrails(working, [], warnings, {
      recheckEvents: [{
        kind: 'opinion_fix_incomplete',
        changed: [{ drug: '합성약 A', term: '발진', from: 'Probable', to: 'Possible' }],
        message: recheckMsg,
      }],
    });
    const list = Array.from(warnings);
    expect(list).toContain(recheckMsg);
    expect(list.some((w) => w.includes('합성약 A — 발진: 검토의견의 한국형 표기'))).toBe(true);
    expect(list.some((w) => w.includes('합성약 A — 발진: 검토의견의 Naranjo 표기'))).toBe(true);
    expect(list.some((w) => w.includes('합성약 B — 설사: 검토의견의 WHO-UMC'))).toBe(true);
    expect(list.some((w) => w.includes('합성약 A — 발진: 검토의견의 WHO-UMC'))).toBe(false);
    expect(guarded.conflicts.map((c) => `${c.drug}:${c.field}`).sort()).toEqual([
      '합성약 A:kor',
      '합성약 A:naranjo',
      '합성약 A:who',
      '합성약 B:who',
    ]);
  });
});
