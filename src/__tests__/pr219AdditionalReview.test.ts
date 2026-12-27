import { describe, expect, test, vi } from 'vitest';
import { createBlankCase, DEFAULT_REPORT_CONFIG } from '../data/seedCases';
import { indexEmrLocal } from '../domain/emrIndex/index';
import { deriveClinicalFacts, deriveClinicalFactsForPair, deriveDechallengeImproved } from '../domain/temporalFacts';
import { filterAiChecklistAgainstFacts } from '../domain/causalityScoring';
import { verifyTier1GuidelineAudit } from '../domain/verification/guidelineAudit';
import { buildDrugIdentityIndex, canonicalModifiers, drugIdentityKey } from '../domain/verification/drugIdentity';
import { buildDoseGrounding } from '../domain/verification/numericDosing';
import { verifyNumericFormulationGuard } from '../domain/verification/numericGuard';
import { verifyFullTemporalGuard } from '../domain/verification/temporalGuard';
import { decomposedReviewCall } from '../workspace/ai/decomposedReviewExecution';
import { runLongEmrPipeline } from '../workspace/ai/longEmrPipeline';
import { clarificationAnswerMatchesCase } from '../workspace/reviewSnapshot';
import type { AdrCase } from '../types/adr';

function requireFacts(c: AdrCase) {
  const facts = deriveClinicalFacts(c);
  expect(facts).not.toBeNull();
  if (!facts) throw new Error('expected derived clinical facts');
  return facts;
}

function makeSuspect(over: Record<string, unknown> = {}) {
  return {
    drug: '합성약 A',
    kpicQuery: '',
    dose: '',
    doseNote: '',
    freq: '',
    interval: '',
    startDate: '2026-01-05',
    startTime: '',
    endDate: '',
    indication: '',
    meddraCode: '',
    action: '',
    rechallenge: '모름',
    lot: '',
    ...over,
  };
}

function makeAdr(over: Record<string, unknown> = {}) {
  return {
    term: '발진',
    meddra: '',
    startDate: '2026-01-05',
    endDate: '',
    timeNote: '',
    outcome: '',
    sae: '',
    action: '',
    ...over,
  };
}

describe('PR #219 추가 리뷰 — 파이프라인·교정·스냅샷', () => {
  test('413 크기 초과 오류는 의견 누락으로 삼키지 않고 32K 재분할 복구로 위임하며 503은 재시도하지 않는다', async () => {
    const raw = `2026-01-05 합성약 A 50mg 투여 후 발진 발생.\n${'가'.repeat(35000)}`;
    const baseCase = { ...createBlankCase(), id: 'case_413', rawEmr: raw, detail: '' };
    const limit = {
      chars: () => 120000,
      sending: vi.fn(),
      trackMap: () => () => undefined,
      refused: () => false,
      shouldRetrySmall: (err?: string) => Boolean(err && /\b413\b/.test(err)),
      useSmall: vi.fn(),
      guard: (fn: unknown) => fn,
    };
    const sendChatRequest = vi.fn(async (opts: { actionLabel?: string }) => {
      if ((opts.actionLabel ?? '').includes('map')) {
        return { ok: true as const, data: { reply: '{"events":[]}', providerUsed: 'stub', modelUsed: 'm', phiMasked: false } };
      }
      if ((opts.actionLabel ?? '').includes('extract')) {
        return {
          ok: true as const,
          data: {
            reply: JSON.stringify({
              adrRows: [makeAdr({ evidenceSpans: [{ spanId: 'S0001', quote: '발진 발생' }] })],
              suspectRows: [makeSuspect({ dose: '50mg', evidenceSpans: [{ spanId: 'S0001', quote: '합성약 A 50mg' }] })],
              concomRows: [],
              pairEvals: [{ term: '발진', drug: '합성약 A' }],
            }),
            providerUsed: 'stub',
            modelUsed: 'm',
            phiMasked: false,
          },
        };
      }
      return { ok: false as const, error: 'HTTP 413 payload too large' };
    });

    const onError = vi.fn();
    const res = await decomposedReviewCall(
      {
        working: baseCase,
        reportConfig: DEFAULT_REPORT_CONFIG,
        writingSettings: {} as never,
        caseRules: [],
        policy: 'clinical',
        confirmedAnswers: [],
        llmConfig: { provider: 'openai', model: 'm', apiKey: '', endpoint: '' } as never,
        providerStatuses: [],
        signal: new AbortController().signal,
        reportProgress: vi.fn(),
        onAttempt: vi.fn(),
        sendChatRequest: sendChatRequest as never,
        skipLiterature: true,
        evidence: [],
        queriedLiteratureKeys: new Set(),
        userRefs: [],
      } as never,
      null,
      limit as never,
      onError,
    );
    expect(res).toBeNull();
    expect(onError).toHaveBeenCalledWith(expect.stringContaining('413'));

    // 503 일시 오류는 재시도 없이 기존처럼 opinionMissing으로 남는다.
    const doc = indexEmrLocal('2026-01-05 합성약 A 50mg 투여 후 발진 발생.', 'case_503');
    let opinionAttempts = 0;
    const out503 = await runLongEmrPipeline({
      rawEmr: doc.source.rawText,
      caseId: 'case_503',
      reportConfig: DEFAULT_REPORT_CONFIG,
      doc,
      spans: doc.spans,
      annotations: doc.annotations,
      skipLiterature: true,
      enableChunkMap: false,
      isNonRecoverableError: (error) => /\b413\b/.test(error instanceof Error ? error.message : String(error)),
      callAi: async (_prompt, { stage }) => {
        if (stage === 'extract') {
          return JSON.stringify({
            adrRows: [makeAdr({ evidenceSpans: [{ spanId: doc.spans[0].spanId, quote: '발진 발생' }] })],
            suspectRows: [makeSuspect({ dose: '50mg', evidenceSpans: [{ spanId: doc.spans[0].spanId, quote: '합성약 A 50mg' }] })],
            concomRows: [],
            pairEvals: [{ term: '발진', drug: '합성약 A' }],
          });
        }
        opinionAttempts += 1;
        throw new Error('HTTP 503 service unavailable');
      },
    });
    expect(out503.opinionMissing).toBe(true);
    expect(opinionAttempts).toBe(1);
  });

  test('reviewSnapshot 중단 후 경과 답변 확인은 대상 증상 범위와 중단 부정을 공유한다', () => {
    const c = {
      ...createBlankCase(),
      detail: '가상약 중단이나 감량 없이 유지하면서 발열 소실. 발진은 지속.',
      adrRows: [
        makeAdr({ term: '발진', outcome: '' }),
        makeAdr({ term: '발열', outcome: '' }),
      ] as never,
      suspectRows: [makeSuspect({ drug: '가상약', action: '' })] as never,
    };
    const q = {
      id: 'q1',
      question: '발진 호전 여부?',
      slot: 'dechallenge' as const,
      targetAdr: '발진',
      targetDrug: '가상약',
      answerValue: { kind: 'dechallenge' as const, value: 'no' as const },
      status: 'answered' as const,
    };
    expect(clarificationAnswerMatchesCase(q as never, c)).toBeNull();

    const multiStopped = {
      ...createBlankCase(),
      detail: '가상약 중단 후 발열은 소실됨.',
      adrRows: [
        makeAdr({ term: '발진', outcome: '' }),
        makeAdr({ term: '발열', outcome: '' }),
      ] as never,
      suspectRows: [makeSuspect({ drug: '가상약', action: '투여중지' })] as never,
    };
    expect(clarificationAnswerMatchesCase({ ...q, answerValue: { kind: 'dechallenge' as const, value: 'yes' as const } } as never, multiStopped)).toBeNull();
  });
});

describe('PR #219 추가 리뷰 — 약물·시간·경과 정밀도', () => {
  test('푸로세미드·토르세미드 내부의 세미는 제형 수식어로 분리하지 않는다', () => {
    expect(canonicalModifiers('푸로세미드')).toEqual([]);
    expect(canonicalModifiers('토르세미드')).toEqual([]);
    expect(drugIdentityKey('푸로세미드')).toBe('푸로세미드');
    const id = buildDrugIdentityIndex({
      sourceText: '푸로세미드 40mg PO. 토르세미드 10mg PO.',
      knownDrugs: ['푸로세미드', 'Furosemide', '토르세미드'],
    });
    expect(id.contextualRelation('푸로세미드', 'Furosemide', false)).toBe('uncertain');
    expect(id.relationOf('푸로세미드', '푸로세미드')).toBe('same');
  });

  test('연결어미(투여하고)·조사(2g의 약을)·중간 날짜(2026-01-05) 귀속과 타약 차단을 확인한다', () => {
    const conjText = '세프트리악손을 투여하고 500mg의 아목시실린을 투여';
    const conjGuard = verifyNumericFormulationGuard({
      rawText: conjText,
      spans: [{ spanId: 'S0001', rawExcerpt: conjText }],
      suspectRows: [makeSuspect({ drug: '세프트리악손', dose: '500mg', startDate: '', evidenceSpans: [{ spanId: 'S0001', quote: conjText }] })] as never,
      knownDrugs: ['세프트리악손', '아목시실린'],
    });
    expect(conjGuard.violations.some((v) => v.code === 'V3' && v.severity === 'error')).toBe(true);

    const particleText = '2g의 세프트리악손을 투여함. 500mg의 아목시실린을 투여함.';
    const particleOk = verifyNumericFormulationGuard({
      rawText: particleText,
      spans: [{ spanId: 'S0001', rawExcerpt: particleText }],
      suspectRows: [
        makeSuspect({ drug: '세프트리악손', dose: '2g', startDate: '', evidenceSpans: [{ spanId: 'S0001', quote: particleText }] }),
        makeSuspect({ drug: '아목시실린', dose: '500mg', startDate: '', evidenceSpans: [{ spanId: 'S0001', quote: particleText }] }),
      ] as never,
    });
    expect(particleOk.violations.filter((v) => v.code === 'V3')).toEqual([]);

    const particleSwap = verifyNumericFormulationGuard({
      rawText: particleText,
      spans: [{ spanId: 'S0001', rawExcerpt: particleText }],
      suspectRows: [
        makeSuspect({ drug: '세프트리악손', dose: '500mg', startDate: '', evidenceSpans: [{ spanId: 'S0001', quote: particleText }] }),
        makeSuspect({ drug: '아목시실린', dose: '2g', startDate: '', evidenceSpans: [{ spanId: 'S0001', quote: particleText }] }),
      ] as never,
    });
    expect(particleSwap.violations.filter((v) => v.code === 'V3' && v.severity === 'error')).toHaveLength(2);

    const datedText = '세프트리악손 2026-01-05 2g IV\n아목시실린 2026-01-06 500mg PO';
    const datedOk = verifyNumericFormulationGuard({
      rawText: datedText,
      spans: [{ spanId: 'S0001', rawExcerpt: datedText }],
      suspectRows: [
        makeSuspect({ drug: '세프트리악손', dose: '2g', startDate: '2026-01-05', evidenceSpans: [{ spanId: 'S0001', quote: datedText }] }),
        makeSuspect({ drug: '아목시실린', dose: '500mg', startDate: '2026-01-06', evidenceSpans: [{ spanId: 'S0001', quote: datedText }] }),
      ] as never,
    });
    expect(datedOk.violations.filter((v) => v.code === 'V3')).toEqual([]);

    const singleRowOther = verifyNumericFormulationGuard({
      rawText: '세프트리악손 2g IV 투여. 아목시실린 PO 투여.',
      spans: [{ spanId: 'S0001', rawExcerpt: '세프트리악손 2g IV 투여. 아목시실린 PO 투여.' }],
      suspectRows: [makeSuspect({ drug: '아목시실린', dose: '2g', startDate: '', evidenceSpans: [{ spanId: 'S0001', quote: '세프트리악손 2g IV 투여. 아목시실린 PO 투여.' }] })] as never,
      knownDrugs: ['세프트리악손', '아목시실린'],
    });
    expect(singleRowOther.violations.some((v) => v.code === 'V3' && v.severity === 'error')).toBe(true);
    expect(buildDoseGrounding('세프트리악손 2026-01-05 2g IV', ['세프트리악손']).facts[0]?.drug).toBe('세프트리악손');
  });

  test('V2 시각 괄호는 해당 행 증상명의 명시 발생·발현만 허용하고 부정·타증상·가능성·같은 날 관찰 메모는 보류한다', () => {
    for (const term of ['두드러기', '전신 두드러기']) {
      const onsetLabel = verifyFullTemporalGuard({
        suspectRows: [makeSuspect({ startDate: '2026-01-05', startTime: '14:00' })] as never,
        adrRows: [makeAdr({ term, startDate: '2026-01-05', timeNote: '10:30 (전신 두드러기 발생)' })] as never,
        concomRows: [],
      });
      expect(onsetLabel.violations.some((v) => v.code === 'V2'), term).toBe(true);
    }

    for (const timeNote of [
      '10:30 (두드러기 발생하지 않음)',
      '10:30 (발생 없음)',
      '10:30 (발진 발생)',
      '10:30 (두드러기 발생 가능성)',
      '10:30 (외래 관찰)',
    ]) {
      const ignored = verifyFullTemporalGuard({
        suspectRows: [makeSuspect({ startDate: '2026-01-05', startTime: '14:00' })] as never,
        adrRows: [makeAdr({ term: '두드러기', startDate: '2026-01-05', timeNote })] as never,
        concomRows: [],
      });
      expect(ignored.violations.filter((v) => v.code === 'V2'), timeNote).toEqual([]);
    }

    for (const obsNote of ['2026-01-05 10:30 외래에서 관찰', '2026-01-05 14:00 외래에서 관찰']) {
      const sameDayObsCase = {
        ...createBlankCase(),
        suspectRows: [makeSuspect({ startDate: '2026-01-05', startTime: '11:00' })] as never,
        adrRows: [makeAdr({ startDate: '', timeNote: obsNote })] as never,
      };
      expect(deriveClinicalFactsForPair(sameDayObsCase, sameDayObsCase.adrRows[0], sameDayObsCase.suspectRows[0]).temporalOk, obsNote).toBeNull();
    }

    const prevDayObsCase = {
      ...createBlankCase(),
      suspectRows: [makeSuspect({ startDate: '2026-01-05', startTime: '' })] as never,
      adrRows: [makeAdr({ startDate: '', timeNote: '2026-01-04 10:30 외래에서 관찰' })] as never,
    };
    const prevObsFacts = deriveClinicalFactsForPair(prevDayObsCase, prevDayObsCase.adrRows[0], prevDayObsCase.suspectRows[0]);
    expect(prevObsFacts.temporalOk).toBeNull();
    expect(prevObsFacts.temporalState).not.toBe('contradictory');
    const keptObsTime = filterAiChecklistAgainstFacts(
      [{ label: '1. 시간적 선후관계', state: 'ok', score: 3, note: 'ai' }],
      'kor',
      prevObsFacts,
    );
    expect(keptObsTime).toHaveLength(1);
    const obsAudit = verifyTier1GuidelineAudit({
      facts: prevObsFacts,
      ruleWho: 'Conditional (평가곤란)',
      aiWho: 'Probable (상당히 확실함)',
      opinion: '',
      policy: 'clinical',
    });
    expect(obsAudit.violations.filter((v) => v.code === 'V5' && v.severity === 'error')).toEqual([]);
  });

  test('중단·감량 없이, 취소된 배제, 발현 후 악화·무관 기존약, 감소 포함 증상, 지속 후 호전, 인과성 의심을 구분한다', () => {
    const noStopCase = {
      ...createBlankCase(),
      detail: '가상약 중단이나 감량 없이 유지하면서 발진 회복됨',
      suspectRows: [makeSuspect({ drug: '가상약', action: '' })] as never,
      adrRows: [makeAdr({ outcome: '회복됨' })] as never,
    };
    expect(requireFacts(noStopCase).dechallengeImproved).toBeNull();

    const canceledExcl = {
      ...createBlankCase(),
      detail: '기저질환 악화 가능성 낮음으로 판단되며 배양검사 진행 중.',
      suspectRows: [makeSuspect()] as never,
      adrRows: [makeAdr()] as never,
    };
    const canceledFacts = requireFacts(canceledExcl);
    expect(canceledFacts.nonDrugExplain).not.toBe(false);
    expect(canceledFacts.nonDrugExplain).toBeNull();

    for (const detail of [
      '세프트리악손 투여 30분 후 두드러기 발현. 이후 증상 악화되어 에피네프린 투여함.',
      '세프트리악손 투여 후 두드러기 발현. 신기능 악화 없이 유지함.',
      '세프트리악손 투여 후 두드러기 발현. 기존 복용 중인 혈압약은 유지함.',
    ]) {
      const c = {
        ...createBlankCase(),
        detail,
        suspectRows: [makeSuspect({ drug: '세프트리악손', startDate: '2026-01-05', startTime: '' })] as never,
        adrRows: [makeAdr({ term: '두드러기', startDate: '2026-01-05', timeNote: '' })] as never,
      };
      expect(deriveClinicalFactsForPair(c, c.adrRows[0], c.suspectRows[0]).temporalOk, detail).toBe(true);
    }

    expect(deriveDechallengeImproved(true, '회복되지 않음', '가상약 중단 후 혈소판 감소 심화됨.', '혈소판 감소', true)).toBe(false);
    expect(deriveDechallengeImproved(true, '회복됨', '가상약 중단 후 발진 지속되어 항히스타민제 투여. 이후 3일 뒤 호전됨.', '발진', true)).toBeNull();
    expect(deriveDechallengeImproved(true, '회복됨', '가상약 중단 후 발진 지속.', '발진', true)).toBeNull();
    expect(deriveDechallengeImproved(true, '', '가상약 중단 후 발진 지속.', '발진', true)).toBe(false);
    expect(deriveDechallengeImproved(true, '', '가상약 중단 후 설사 지속. 이후 발열 호전됨.', '설사', true)).toBe(false);
    expect(deriveDechallengeImproved(true, '', '가상약 중단 후 설사 지속. 이후 호전 없음.', '설사', true)).toBe(false);
    expect(deriveDechallengeImproved(true, '회복됨', '가상약 중단 후 발진 호전되어 약물 이상반응으로 의심됨.', '발진', true)).toBe(true);

    // 모호한 자유서술 및 명확한 회복 결과(outcome='회복됨')와의 충돌은 false로 확정하지 않아 AI +3과 Probable V5를 훼손하지 않는다.
    const conflictCases: Array<[string, string, string]> = [
      ['가상약 중단 후 설사 악화 없이 지냄', '설사', ''],
      ['가상약 중단 후 설사 악화는 관찰되지 않음', '설사', ''],
      ['가상약 중단 후 설사 지속되었으나 횟수는 줄어듦', '설사', ''],
      ['가상약 중단 후 설사 지속. 이후 호전됨.', '설사', ''],
      ['가상약 중단 후 설사 지속, 이후 호전됨.', '설사', ''],
      ['가상약 중단 후에도 이틀간 발진 지속, 5일째 소실됨.', '발진', '회복됨'],
    ];
    for (const [detail, term, outcome] of conflictCases) {
      const c = {
        ...createBlankCase(),
        detail,
        suspectRows: [makeSuspect({ drug: '가상약', startDate: '2026-01-01', action: '투여중지' })] as never,
        adrRows: [makeAdr({ term, startDate: '2026-01-03', outcome })] as never,
      };
      const pairFacts = deriveClinicalFactsForPair(c, c.adrRows[0], c.suspectRows[0]);
      expect(pairFacts.dechallengeImproved, detail).toBeNull();
      const filteredKor = filterAiChecklistAgainstFacts(
        [{ label: '2. 투여중단 후 반응', state: 'ok', score: 3, note: 'ai' }],
        'kor',
        pairFacts,
      );
      expect(filteredKor, detail).toHaveLength(1);
      const audit = verifyTier1GuidelineAudit({
        facts: { ...pairFacts, concomCanExplain: false, nonDrugExplain: false },
        ruleWho: 'Possible (가능함)',
        aiWho: 'Probable (상당히 확실함)',
        opinion: '',
        policy: 'clinical',
      });
      expect(audit.violations.filter((v) => v.code === 'V5' && v.severity === 'error'), detail).toEqual([]);
    }
  });
});
