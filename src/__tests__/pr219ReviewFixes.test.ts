import { describe, expect, test } from 'vitest';
import { createBlankCase } from '../data/seedCases';
import { deriveClinicalFacts, deriveClinicalFactsForPair, deriveDechallengeImproved } from '../domain/temporalFacts';
import { buildDoseGrounding } from '../domain/verification/numericDosing';
import { deriveKnownDrugs } from '../domain/verification/numericEvidence';
import { verifyNumericFormulationGuard } from '../domain/verification/numericGuard';
import { previousRowsFor } from '../domain/verification/previousRows';
import { mergeStepARepairPatch } from '../workspace/ai/stepARepairMerge';
import { preserveHeldRowEdits } from '../workspace/heldReviewPreservation';
import { applyReviewResponse, formatChatReviewReply } from '../workspace/reviewResult';
import { buildPairEvalsForCase } from '../workspace/pairEvaluation';
import type { EmrSpan } from '../types/emrIndex';
import type { VerificationViolation } from '../domain/verification/types';
import type { AdrCase } from '../types/adr';

function requireFacts(c: AdrCase) {
  const facts = deriveClinicalFacts(c);
  expect(facts).not.toBeNull();
  if (!facts) throw new Error('expected derived clinical facts');
  return facts;
}

function makeSpan(spanId: string, rawExcerpt: string): EmrSpan {
  return {
    sourceId: 'src',
    caseId: 'case_pr219',
    spanId,
    seq: 0,
    nodeLevel: 2,
    docType: 'note',
    sectionKind: 'note',
    charStart: 0,
    charEnd: rawExcerpt.length,
    lineStart: 1,
    lineEnd: 1,
    rawExcerpt,
  };
}

function makeSuspect(over: Record<string, unknown> = {}) {
  return {
    drug: 'Alpha',
    kpicQuery: '',
    dose: '',
    doseNote: '',
    freq: '',
    interval: '',
    startDate: '2026-01-01',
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

function makeConcom(over: Record<string, unknown> = {}) {
  return {
    drug: 'Aspirin',
    kpicQuery: '',
    dose: '',
    doseNote: '',
    freq: '',
    interval: '',
    startDate: '2026-01-01',
    startTime: '',
    endDate: '',
    indication: '',
    meddraCode: '',
    action: '',
    note: '',
    ...over,
  };
}

function makeAdr(over: Record<string, unknown> = {}) {
  return {
    term: '발진',
    meddra: '',
    startDate: '2026-01-01',
    endDate: '',
    timeNote: '',
    outcome: '',
    sae: '',
    action: '',
    ...over,
  };
}

describe('PR #219 리뷰 회귀 — 약물 귀속·제형 행 대응', () => {
  test('서로 독립된 두 약이 원문과 표에 모두 있고 타약만 용량을 소유하면 인용 자체로 면제하지 않고 차단한다', () => {
    const rawText = 'Aspirin 100mg 투여.\nGammax 투여 중.';
    const spans = [{ spanId: 'S0001', rawExcerpt: rawText }];

    const crossQuote = verifyNumericFormulationGuard({
      rawText,
      spans,
      concomRows: [makeConcom({ drug: 'Aspirin', dose: '100mg', evidenceSpans: [{ spanId: 'S0001', quote: 'Aspirin 100mg 투여.' }] })] as never,
      suspectRows: [makeSuspect({ drug: 'Gammax', dose: '100mg', evidenceSpans: [{ spanId: 'S0001', quote: 'Aspirin 100mg 투여.' }] })] as never,
    });
    expect(crossQuote.violations.some((v) => v.code === 'V3' && v.severity === 'error' && v.rowKey === 'Gammax')).toBe(true);

    const selfQuote = verifyNumericFormulationGuard({
      rawText,
      spans,
      concomRows: [makeConcom({ drug: 'Aspirin', dose: '100mg', evidenceSpans: [{ spanId: 'S0001', quote: 'Aspirin 100mg 투여.' }] })] as never,
      suspectRows: [makeSuspect({ drug: 'Gammax', dose: '100mg', evidenceSpans: [{ spanId: 'S0001', quote: 'Gammax 투여 중.' }] })] as never,
    });
    expect(selfQuote.violations.some((v) => v.code === 'V3' && v.severity === 'error' && v.rowKey === 'Gammax')).toBe(true);
  });

  test('한 절 한 약·한 용량 서술은 귀속을 유지하고, 복수 약·중단 수식 절은 귀속하지 않는다', () => {
    const rawText = 'Alpha 를 아침 식후에 50mg 투여. Beta 20mg 투여.';
    const spans = [{ spanId: 'S0001', rawExcerpt: rawText }];
    const ok = verifyNumericFormulationGuard({
      rawText,
      spans,
      suspectRows: [
        makeSuspect({ drug: 'Alpha', dose: '50mg', startDate: '', evidenceSpans: [{ spanId: 'S0001', quote: rawText }] }),
        makeSuspect({ drug: 'Beta', dose: '20mg', startDate: '', evidenceSpans: [{ spanId: 'S0001', quote: rawText }] }),
      ] as never,
    });
    expect(ok.violations.filter((v) => v.code === 'V3')).toEqual([]);

    const multi = buildDoseGrounding('Alpha 대신 Beta 20mg 투여.', ['Alpha', 'Beta']);
    expect(multi.facts[0]?.drug).not.toBe('Alpha');
    const stopped = buildDoseGrounding('Alpha 중단 후 20mg 투여.', ['Alpha']);
    expect(stopped.facts[0]?.drug).toBe('');
  });

  test('괄호 밖 약명이 괄호 안 타약(중단/변경 후)보다 우선 소유한다', () => {
    const rawText = 'Alpha (BetaDrug 중단/변경 후) 50mg';
    const spans = [{ spanId: 'S0001', rawExcerpt: rawText }];
    const grounding = buildDoseGrounding(rawText, ['Alpha', 'BetaDrug']);
    expect(grounding.facts).toHaveLength(1);
    expect(grounding.facts[0]?.drug).toBe('Alpha');

    const ok = verifyNumericFormulationGuard({
      rawText,
      spans,
      suspectRows: [makeSuspect({ drug: 'Alpha', dose: '50mg', startDate: '', evidenceSpans: [{ spanId: 'S0001', quote: rawText }] })] as never,
      concomRows: [makeConcom({ drug: 'BetaDrug', startDate: '' })] as never,
    });
    expect(ok.violations.filter((v) => v.code === 'V3')).toEqual([]);
  });

  test('행 대응은 상충 제형(vial vs tab)을 합치지 않고, 제형 정규화(50U vial)는 유지한다', () => {
    expect(deriveKnownDrugs([{ drug: 'Example 50U vial' }])).toEqual(['Example']);
    expect(previousRowsFor(
      [{ drug: 'Example tab', dose: '50U' }],
      0,
      'dose',
      [{ drug: 'Example vial', dose: '50U' }],
    )).toEqual([]);
    expect(previousRowsFor(
      [{ drug: 'Example 50U 바이알', dose: '50U' }],
      0,
      'dose',
      [{ drug: 'Example 50U vial', dose: '50U' }],
    )).toHaveLength(1);
    expect(previousRowsFor(
      [{ drug: 'Example 50U', dose: '50U' }],
      0,
      'dose',
      [{ drug: 'Example 50U vial', dose: '50U' }],
    )).toHaveLength(1);
  });
});

describe('PR #219 리뷰 회귀 — 시간·부정·중단 경과·대체원인', () => {
  test('같은 날 시각 칸 공란의 명확한 투여 후 발현 서술은 plausible_narrative로 두고 역전·자정·타약은 보류한다', async () => {
    const narratives = [
      '10:00 x 투여 후 10:30 발진 발생',
      '10:00 x 투여 30분 후 발진 발생',
      '09:00 활력징후 측정. x 투여 후 두드러기 발생',
    ];
    for (const detail of narratives) {
      const c = {
        ...createBlankCase(),
        detail,
        suspectRows: [makeSuspect({ drug: 'x', startDate: '2026-01-01', startTime: '' })] as never,
        adrRows: [makeAdr({ term: detail.includes('두드러기') ? '두드러기' : '발진', startDate: '2026-01-01', timeNote: '' })] as never,
      };
      const facts = deriveClinicalFactsForPair(c, c.adrRows[0], c.suspectRows[0]);
      expect(facts.temporalOk, detail).toBe(true);
      expect(facts.temporalState, detail).toBe('plausible_narrative');
    }

    const blocked = [
      '14:00 x 투여 후 09:00 발진 발생',
      '23:30 x 투여 후 00:30 발진 발생',
      '23:30 x 투여 60분 후 발진 발생',
    ];
    for (const detail of blocked) {
      const c = {
        ...createBlankCase(),
        detail,
        suspectRows: [makeSuspect({ drug: 'x', startDate: '2026-01-01', startTime: '' })] as never,
        adrRows: [makeAdr({ term: '발진', startDate: '2026-01-01', timeNote: '' })] as never,
      };
      expect(deriveClinicalFactsForPair(c, c.adrRows[0], c.suspectRows[0]).temporalOk, detail).toBeNull();
    }

    const pairCase = {
      ...createBlankCase(),
      detail: '10:00 x 투여 후 10:30 발진 발생',
      suspectRows: [makeSuspect({ drug: 'x', startDate: '2026-01-01', startTime: '' })] as never,
      adrRows: [makeAdr({ term: '발진', startDate: '2026-01-01', timeNote: '' })] as never,
      evalSummary: {
        ...createBlankCase().evalSummary,
        pairEvals: [{
          term: '발진', drug: 'x', who: 'Possible (가능함)',
          koreanScore: 0, koreanGrade: '가능함',
          korItems: [{ label: '1. 투여와 발현의 시간적 관련성', state: 'unknown', score: 0, note: 'ai' }],
          naranjoScore: 0, naranjoGrade: 'Possible',
          naranjoItems: [
            { label: '1. 기존 보고', state: 'unknown', score: 0, note: 'ai' },
            { label: '2. 시간적 선후관계', state: 'unknown', score: 0, note: 'ai' },
          ],
        }],
      },
    };
    const prevPairs = [{
      id: 'p1', term: '발진', drug: 'x', who: 'Possible (가능함)',
      kor: '가능함 (0점)', naranjo: 'Possible (0점)', ctcae: '미평가', sae: '', outcome: '', source: 'ai' as const,
      korItems: [{ label: '1. 투여와 발현의 시간적 관련성', state: 'na' as const, score: 0, note: 'ai' }],
      naranjoItems: [
        { label: '1. 기존 보고', state: 'na' as const, score: 0, note: 'ai' },
        { label: '2. 시간적 선후관계', state: 'na' as const, score: 0, note: 'ai' },
      ],
    }];
    const [evalPair] = await buildPairEvalsForCase(pairCase as never, 'clinical', prevPairs);
    expect(evalPair.korItems?.[0]?.score).toBe(0);
    expect(evalPair.naranjoItems?.[1]?.score).toBe(0);
  });

  test('괄호 라벨 (발현)/(투여)와 한국어 완전 날짜 시각 결합을 지원하되 비정상 라벨과 부분 날짜는 거부한다', () => {
    const reversed = {
      ...createBlankCase(),
      suspectRows: [makeSuspect({ startDate: '2026-12-01', startTime: '14:00 (투여)' })] as never,
      adrRows: [makeAdr({ startDate: '2026-12-01', timeNote: '09:00 (발현)' })] as never,
    };
    expect(deriveClinicalFactsForPair(reversed, reversed.adrRows[0], reversed.suspectRows[0]).temporalOk).toBe(false);

    const badLabel = {
      ...createBlankCase(),
      suspectRows: [makeSuspect({ startDate: '2026-12-01', startTime: '14:00' })] as never,
      adrRows: [makeAdr({ startDate: '2026-12-01', timeNote: '09:00 (발현 아님)' })] as never,
    };
    expect(deriveClinicalFactsForPair(badLabel, badLabel.adrRows[0], badLabel.suspectRows[0]).temporalOk).toBeNull();

    const koreanDate = {
      ...createBlankCase(),
      suspectRows: [makeSuspect({ startDate: '2026년 12월 1일', startTime: '09:00' })] as never,
      adrRows: [makeAdr({ startDate: '2026년 12월 1일', timeNote: '14:00' })] as never,
    };
    const krFacts = deriveClinicalFactsForPair(koreanDate, koreanDate.adrRows[0], koreanDate.suspectRows[0]);
    expect(krFacts.temporalOk).toBe(true);
    expect(krFacts.temporalState).toBe('plausible_dated');

    const partialKorean = {
      ...createBlankCase(),
      suspectRows: [makeSuspect({ startDate: '2026년 12월', startTime: '09:00' })] as never,
      adrRows: [makeAdr({ startDate: '2026년 12월', timeNote: '14:00' })] as never,
    };
    expect(deriveClinicalFactsForPair(partialKorean, partialKorean.adrRows[0], partialKorean.suspectRows[0]).temporalOk).toBeNull();
  });

  test('환자 일반 주어와 복수 ADR 앞 주어(설사는 중단 후에도 지속)를 구분 처리한다', () => {
    expect(deriveDechallengeImproved(true, '', '중단 후 환자 증상 호전', '발진', true)).toBe(true);
    expect(deriveDechallengeImproved(true, '', '중단 후 환자의 증상은 호전 없음', '발진', true)).toBe(false);
    expect(deriveDechallengeImproved(true, '', '중단 후 환자 증상 호전', '발진', false)).toBeNull();
    expect(deriveDechallengeImproved(true, '', '설사는 중단 후에도 지속.', '설사', false)).toBe(false);
    expect(deriveDechallengeImproved(true, '', '설사는 중단 후에도 지속.', '발진', false)).toBeNull();
  });

  test('중단/감량 미시행 부정은 중단 호전으로 판정하지 않고(null) 중단 후 호전 없이 지속은 false로 유지한다', () => {
    for (const detail of ['약물 중단은 필요하지 않아 유지함', '감량은 시행하지 않음', '합성약 A 중단을 아직 하지 않음.']) {
      const c = {
        ...createBlankCase(),
        detail,
        suspectRows: [makeSuspect({ drug: '합성약 A', action: '' })] as never,
        adrRows: [makeAdr({ outcome: '회복됨' })] as never,
      };
      const facts = requireFacts(c);
      expect(facts.dechallengeImproved, detail).toBeNull();
    }
    const stoppedCase = {
      ...createBlankCase(),
      detail: '의심약 중단 후 설사 호전 없이 지속',
      suspectRows: [makeSuspect({ action: '' })] as never,
      adrRows: [makeAdr({ term: '설사', outcome: '' })] as never,
    };
    expect(requireFacts(stoppedCase).dechallengeImproved).toBe(false);
    const keptStoppedCase = {
      ...createBlankCase(),
      detail: '의심약 중단 유지함',
      suspectRows: [makeSuspect({ action: '' })] as never,
      adrRows: [makeAdr({ term: '설사', outcome: '회복됨' })] as never,
    };
    expect(requireFacts(keptStoppedCase).dechallengeImproved).toBe(true);
  });

  test('음성 검사 결과로 명시 배제된 경우와 검사 필요 없음 배제는 nonDrugExplain=false로 구분한다', () => {
    for (const detail of ['혈액배양 시행 결과 음성으로 감염 원인 배제', '검사 필요 없이 비약물 요인 배제']) {
      const c = {
        ...createBlankCase(),
        detail,
        suspectRows: [makeSuspect()] as never,
        adrRows: [makeAdr()] as never,
      };
      expect(requireFacts(c).nonDrugExplain, detail).toBe(false);
    }
    for (const detail of ['감염 배제 위해 배양검사 시행 예정', '다른 원인 언급 없음']) {
      const c = {
        ...createBlankCase(),
        detail,
        suspectRows: [makeSuspect()] as never,
        adrRows: [makeAdr()] as never,
      };
      expect(requireFacts(c).nonDrugExplain, detail).toBeNull();
    }
  });
});

describe('PR #219 리뷰 회귀 — 수리 병합·보류 행·수동 의견 보존', () => {
  test('같은 날 시각 충돌 인용 추가는 거부하고 같은 시각 인용은 허용한다', () => {
    const spans = [
      makeSpan('S0001', '2026-01-01 09:00 Alpha 25mg'),
      makeSpan('S0002', '2026-01-01 14:00 Alpha 50mg'),
      makeSpan('S0003', '2026-01-01 09:00 Alpha 50mg'),
    ];
    const initialRows = {
      adrRows: [makeAdr({ evidenceSpans: [{ spanId: 'S0001', quote: '2026-01-01 09:00 Alpha 25mg' }] })] as never,
      suspectRows: [makeSuspect({
        drug: 'Alpha', startDate: '2026-01-01', startTime: '09:00', doseNote: '50mg',
        evidenceSpans: [{ spanId: 'S0001', quote: '2026-01-01 09:00 Alpha 25mg' }],
      })] as never,
      concomRows: [] as never,
      pairEvals: [{ term: '발진', drug: 'Alpha' }],
    };
    const v3: VerificationViolation = {
      code: 'V3', severity: 'error', message: '용량 오류', rowKey: 'Alpha',
      details: { kind: 'suspect', rowIndex: 0, rowKey: 'Alpha', field: 'doseNote', reason: 'dosage', value: '50mg' },
    };
    const conflict = mergeStepARepairPatch({
      initialRows,
      rawParsed: { suspectRows: [{ _rowId: 'sus_0', evidenceSpans: [{ spanId: 'S0002', quote: '2026-01-01 14:00 Alpha 50mg' }] }] },
      violations: [v3],
      spans,
    });
    expect(conflict).toBeNull();

    const sameClock = mergeStepARepairPatch({
      initialRows,
      rawParsed: { suspectRows: [{ _rowId: 'sus_0', evidenceSpans: [{ spanId: 'S0003', quote: '2026-01-01 09:00 Alpha 50mg' }] }] },
      violations: [v3],
      spans,
    });
    expect(sameClock?.suspectRows[0].evidenceSpans?.map((r) => r.spanId)).toEqual(['S0001', 'S0003']);
  });

  test('V1 수리가 sae 보유 ADR의 term을 다른 증상으로 바꾸면 이전 sae 이식을 막고 패치를 거부한다', () => {
    const spans = [makeSpan('S0001', '발진 확인, 아나필락시스 확인')];
    const initialRows = {
      adrRows: [makeAdr({
        term: '발진', sae: '비중대',
        evidenceSpans: [{ spanId: 'S9999', quote: '없음' }],
      })] as never,
      suspectRows: [makeSuspect({ evidenceSpans: [{ spanId: 'S0001', quote: '발진 확인' }] })] as never,
      concomRows: [] as never,
      pairEvals: [{ term: '발진', drug: 'Alpha' }],
    };
    const v1: VerificationViolation = {
      code: 'V1', severity: 'error', message: '인용 오류', rowKey: '발진',
      details: { kind: 'adr', rowIndex: 0, rowKey: '발진' },
    };
    const renamed = mergeStepARepairPatch({
      initialRows,
      rawParsed: { adrRows: [{ _rowId: 'adr_0', term: '아나필락시스', sae: '중대 (입원/연장)', evidenceSpans: [{ spanId: 'S0001', quote: '아나필락시스 확인' }] }] },
      violations: [v1],
      spans,
    });
    expect(renamed).toBeNull();

    const sameTerm = mergeStepARepairPatch({
      initialRows,
      rawParsed: { adrRows: [{ _rowId: 'adr_0', term: '발진', evidenceSpans: [{ spanId: 'S0001', quote: '발진 확인' }] }] },
      violations: [v1],
      spans,
    });
    expect(sameTerm?.adrRows[0]).toMatchObject({ term: '발진', sae: '비중대' });
    expect(sameTerm?.adrRows[0].evidenceSpans?.[0].spanId).toBe('S0001');
  });

  test('한 행 삭제와 동명 다른 회차 개명이 동시에 일어나면 고아 Alpha 쌍을 남기지 않는다', () => {
    const spans = [makeSpan('S0001', 'Alpha 50mg Alpha 25mg Beta 25mg')];
    const initialRows = {
      adrRows: [makeAdr({ evidenceSpans: [{ spanId: 'S0001', quote: 'Alpha 50mg' }] })] as never,
      suspectRows: [
        makeSuspect({ drug: 'Alpha 50mg', evidenceSpans: [{ spanId: 'S0001', quote: 'Alpha 50mg' }] }),
        makeSuspect({ drug: 'Alpha 25mg', evidenceSpans: [{ spanId: 'S0001', quote: 'Alpha 25mg' }] }),
      ] as never,
      concomRows: [] as never,
      pairEvals: [{ term: '발진', drug: 'Alpha' }, { term: '발진', drug: 'Alpha 25mg' }],
    };
    const merged = mergeStepARepairPatch({
      initialRows,
      rawParsed: {
        suspectRows: [
          { _rowId: 'sus_0', delete: true },
          { _rowId: 'sus_1', drug: 'Beta 25mg' },
        ],
      },
      violations: [
        { code: 'V1', severity: 'error', message: '오류', rowKey: 'Alpha 50mg', details: { kind: 'suspect', rowIndex: 0, rowKey: 'Alpha 50mg' } },
        { code: 'V1', severity: 'error', message: '오류', rowKey: 'Alpha 25mg', details: { kind: 'suspect', rowIndex: 1, rowKey: 'Alpha 25mg' } },
      ],
      spans,
    });
    expect(merged?.pairEvals).toEqual([{ term: '발진', drug: 'Beta 25mg' }]);
  });

  test('보류 스냅샷에서 삭제된 옛 회차는 신규 회차를 막지 않고, 날짜가 용량·횟수 교환보다 우선한다', () => {
    const deletedOld = {
      ...createBlankCase(),
      suspectRows: [],
      pendingProposals: [{
        id: 'sp_numeric_suspect_1',
        kind: 'suspect' as const,
        label: '수치·함량 보류 확인 (의심약 표)',
        summary: 'Drug A',
        payload: { suspectRows: [{ drug: 'Drug A', startDate: '2026-01-01', dose: '100mg' }] },
        applied: false,
        confirmOnly: true,
      }],
    };
    const keptNew = preserveHeldRowEdits(deletedOld, {
      suspectRows: [makeSuspect({ drug: 'Drug A', startDate: '2026-03-01', dose: '200mg' })] as never,
    });
    expect(keptNew.suspectRows?.map((r) => [r.startDate, r.dose])).toEqual([['2026-03-01', '200mg']]);

    const suppressedSame = preserveHeldRowEdits(deletedOld, {
      suspectRows: [makeSuspect({ drug: 'Drug A', startDate: '2026-01-01', dose: '100mg' })] as never,
    });
    expect(suppressedSame.suspectRows).toEqual([]);

    const swapped = {
      ...createBlankCase(),
      suspectRows: [
        makeSuspect({ drug: 'Alpha', startDate: '2026-01-01', dose: '2', freq: '2' }),
        makeSuspect({ drug: 'Alpha', startDate: '2026-02-01', dose: '1', freq: '1' }),
      ] as never,
      pendingProposals: [{
        id: 'sp_numeric_suspect_2',
        kind: 'suspect' as const,
        label: '수치·함량 보류 확인 (의심약 표)',
        summary: 'Alpha',
        payload: {
          suspectRows: [
            makeSuspect({ drug: 'Alpha', startDate: '2026-01-01', dose: '1', freq: '1' }),
            makeSuspect({ drug: 'Alpha', startDate: '2026-02-01', dose: '2', freq: '2' }),
          ],
        },
        applied: false,
        confirmOnly: true,
      }],
    };
    const mergedSwap = preserveHeldRowEdits(swapped, {
      suspectRows: [
        makeSuspect({ drug: 'Alpha', startDate: '2026-01-01', dose: '1', freq: '1' }),
        makeSuspect({ drug: 'Alpha', startDate: '2026-02-01', dose: '2', freq: '2' }),
      ] as never,
    });
    expect(mergedSwap.suspectRows?.map((r) => [r.startDate, r.dose, r.freq])).toEqual([
      ['2026-01-01', '2', '2'],
      ['2026-02-01', '1', '1'],
    ]);
  });

  test('Step C 의견 생성 실패 시 기존 수동 의견([중대한 이상사례])을 중대성 재조정으로 덮어쓰지 않는다', () => {
    const existing = {
      ...createBlankCase(),
      opinion: '[중대한 이상사례] 수동 검토의견 원문 유지.',
      adrRows: [makeAdr({ term: '발진', sae: '비중대' })] as never,
    };
    const res = applyReviewResponse(
      existing,
      { ok: true, data: { adrRows: [makeAdr({ term: '발진', sae: '비중대' })] } as never, cleanReply: '', warnings: [] },
      { preserveOpinion: true },
    );
    expect(res.working.opinion).toBe('[중대한 이상사례] 수동 검토의견 원문 유지.');
  });

  test('채팅 리뷰 응답은 의견 생성 실패를 일반 연결 실패와 구분해 안내한다', () => {
    expect(formatChatReviewReply({ opinionError: '의견 없음', error: '의견 없음', summary: '' }))
      .toContain('기존 의견과 평가표는 유지했습니다');
    expect(formatChatReviewReply({ error: 'network', summary: '' }))
      .toContain('규칙 엔진 평가와 문헌 조회만 반영했습니다');
  });
});
