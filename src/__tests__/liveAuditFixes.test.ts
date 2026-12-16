import { describe, expect, test } from 'vitest';

import { createBlankCase, DEFAULT_REPORT_CONFIG } from '../data/seedCases';
import { computeWhoGrade } from '../domain/causalityRules';
import { inferObjectiveCtcaeFromCase } from '../domain/severityInference';
import { deriveClinicalFacts, deriveTemporalEvidence } from '../domain/temporalFacts';
import type { AdrCase, AdrRow, ConcomRow, SuspectRow } from '../types/adr';
import { buildStepCPrompt } from '../utils/promptStages';
import { appendDateIssueWarning, comparePartialDates, isAfterToday, isValidDrugDate, isValidIsoDate } from '../utils/dateValidation';
import { runLongEmrPipeline } from '../workspace/ai/longEmrPipeline';
import { buildParsedReview } from '../workspace/ai/reviewReplySpans';
import { buildPairEvalsForCase } from '../workspace/pairEvaluation';

function makeAdr(over: Partial<AdrRow>): AdrRow {
  return {
    term: '', meddra: '', startDate: '', endDate: '', timeNote: '', outcome: '', sae: '', action: '',
    ...over,
  };
}

function makeSuspect(over: Partial<SuspectRow>): SuspectRow {
  return {
    drug: '', kpicQuery: '', dose: '', doseNote: '', freq: '', interval: '',
    startDate: '', endDate: '', indication: '', meddraCode: '', action: '', rechallenge: '', lot: '',
    ...over,
  };
}

function makeConcom(over: Partial<ConcomRow>): ConcomRow {
  return {
    drug: '', kpicQuery: '', dose: '', doseNote: '', freq: '', interval: '',
    startDate: '', endDate: '', indication: '', meddraCode: '', action: '', note: '',
    ...over,
  };
}

describe('Live-audit deterministic fixes (100% synthetic)', () => {
  test('post-prescription Korean narrative and timeNote observation date establish plausible_narrative', () => {
    const c: AdrCase = {
      ...createBlankCase(),
      id: 'synth_case_narrative',
      detail: '2026-11-01 합성약 A를 처방받은 뒤 2026-11-05 외래에서 근육통이 관찰되었다.',
      adrRows: [makeAdr({ term: '근육통', startDate: '', outcome: '알 수 없음' })],
      suspectRows: [makeSuspect({ drug: '합성약 A 20mg', startDate: '2026-11-01', action: '알 수 없음' })],
    };
    const facts = deriveClinicalFacts(c)!;
    expect(facts.temporalOk).toBe(true);
    expect(facts.temporalState).toBe('plausible_narrative');
    expect(computeWhoGrade(facts)).toBe('Possible (가능함)');

    const withTimeNote: AdrCase = {
      ...createBlankCase(),
      id: 'synth_case_timenote',
      detail: '2026-11-01 합성약 A 처방, 2026-11-05 외래 경과 기록',
      adrRows: [makeAdr({ term: '근육통', startDate: '', timeNote: '2026-11-05 외래에서 관찰 (정확한 발현일 미상)', outcome: '알 수 없음' })],
      suspectRows: [makeSuspect({ drug: '합성약 A 20mg', startDate: '2026-11-01', action: '알 수 없음' })],
    };
    const timeNoteFacts = deriveClinicalFacts(withTimeNote)!;
    expect(timeNoteFacts.temporalOk).toBe(true);
    expect(computeWhoGrade(timeNoteFacts)).toBe('Possible (가능함)');

    const uncertain = deriveTemporalEvidence(
      ['2026-11-01'],
      [],
      '합성약 A 처방 후 증상과의 시간적 선후관계가 확인되지 않아 보완이 필요하다.',
      false,
    );
    expect(uncertain.temporalOk).toBeNull();
    expect(uncertain.temporalState).toBe('plausible_window_only');
  });

  test('parenthesized drug matching resolves single unique drug while preserving substring and dose guards', async () => {
    const c: AdrCase = {
      ...createBlankCase(),
      id: 'synth_parenthesized_pair',
      detail: '합성약B 투여 후 발진 발생, 중단 후 회복됨.',
      adrRows: [makeAdr({ term: '발진', startDate: '2026-10-02', outcome: '회복됨' })],
      suspectRows: [makeSuspect({ drug: '합성약B (genericB)', startDate: '2026-10-01', action: '투여중지' })],
    };
    const linked = await buildPairEvalsForCase(c, 'clinical', [
      { id: 'p1', term: '발진', drug: '합성약B 10mg tab', who: 'Probable (상당히 확실함)', kor: '9점 (Probable)', naranjo: '6점 (Probable)', ctcae: '비중대', sae: '', outcome: '회복됨' },
    ]);
    expect(linked[0].drug).toBe('합성약B (genericB)');
    expect(linked[0].who).not.toBe('미평가');

    const conflictCase: AdrCase = {
      ...c,
      suspectRows: [makeSuspect({ drug: '합성약B (genericB) 10mg', startDate: '2026-10-01', action: '투여중지' })],
    };
    const doseMismatch = await buildPairEvalsForCase(conflictCase, 'clinical', [
      { id: 'p2', term: '발진', drug: '합성약B 20mg tab', who: 'Possible', kor: '', naranjo: '', ctcae: '', sae: '', outcome: '' },
    ]);
    expect(doseMismatch[0].drug).toBe('');
    expect(doseMismatch[0].who).toBe('미평가');
  });

  test('buildParsedReview forwards explicit pairEvals and links only unambiguous multi-suspect mentions', () => {
    const output = {
      ok: true,
      mode: 'decomposed' as const,
      rows: {
        adrRows: [
          makeAdr({ term: '피로감 (합성약A 투여 중)', action: '합성약A 중단' }),
          makeAdr({ term: '피로감 (합성약B 투여 중)', action: '합성약B 중단' }),
          makeAdr({ term: '입마름 (외부언급 약물C)', action: '미확인' }),
        ],
        suspectRows: [
          makeSuspect({ drug: '합성약A', action: '투여중지' }),
          makeSuspect({ drug: '합성약B (genericB)', action: '투여중지' }),
        ],
        concomRows: [makeConcom({ drug: '보조약D' })],
      },
      opinion: '검토 의견입니다.',
      chunkSummaries: [],
      mapCalls: 0,
      extractCalls: 1,
      repairCalls: 0,
      opinionCalls: 1,
      llmCalls: 2,
      spans: [],
      annotations: [],
      pageIndex: [],
      compiledRules: {} as never,
      evidence: [],
      ruleEval: { who: 'Possible (가능함)', kor: '2점 (Possible)', naranjo: '1점 (Possible)', ctcae: '비중대' },
      comparisonCards: [],
      violations: [],
      verification: [],
      repullContext: '',
      repullHits: [],
    };
    const parsed = buildParsedReview(output);
    expect(parsed?.ok).toBe(true);
    if (!parsed?.ok) return;
    expect(parsed.data.causality?.pairs?.map((p) => [p.term, p.drug])).toEqual([
      ['피로감 (합성약A 투여 중)', '합성약A'],
      ['피로감 (합성약B 투여 중)', '합성약B (genericB)'],
    ]);
  });

  test('dateValidation accepts YYYY-MM-DD HH:MM while keeping strict isValidIsoDate', () => {
    expect(isValidDrugDate('2026-12-08 12:40')).toBe(true);
    expect(isValidDrugDate('2026-12-08T09:05')).toBe(true);
    expect(isValidDrugDate('2026-12-08 25:00')).toBe(false);
    expect(isValidDrugDate('2026-12-08 12:75')).toBe(false);
    expect(isValidIsoDate('2026-12-08 12:40')).toBe(false);

    expect(comparePartialDates('2026-12-08 12:00', '2026-12-08 12:40')).toBe(-1);
    expect(comparePartialDates('2026-12-08', '2026-12-08 12:40')).toBe(0);
    expect(isAfterToday('2026-12-08 12:40', '2026-12-08')).toBe(false);

    const warnings: string[] = [];
    appendDateIssueWarning(warnings, '가려움증', '발현일', '2026-12-08 12:40');
    expect(warnings).toEqual([]);
  });

  test('historical or rule-out epinephrine/anaphylaxis context does not trigger CTCAE G4 false positive', () => {
    const historicalCase: AdrCase = {
      ...createBlankCase(),
      detail: '과거력: 2026-07 r/o anaphylaxis (epinephrine 0.5mg IM 투여 후 호전). 금일 경미한 가려움증만 발생.',
      adrRows: [makeAdr({ term: '가려움증', outcome: '회복중' })],
      suspectRows: [makeSuspect({ drug: '합성주사제' })],
    };
    expect(inferObjectiveCtcaeFromCase(historicalCase)).toBeNull();

    const activeCase: AdrCase = {
      ...createBlankCase(),
      detail: '약물 투여 직후 아나필락시스 쇼크 발생하여 응급 에피네프린 투여 및 중환자실 입실 시행.',
      adrRows: [makeAdr({ term: '아나필락시스 쇼크', outcome: '회복중' })],
      suspectRows: [makeSuspect({ drug: '합성주사제' })],
    };
    expect(inferObjectiveCtcaeFromCase(activeCase)?.grade).toBe(4);
  });

  test('Step C prompt forbids internal span markers and long pipeline strips leaked markers', async () => {
    const stepCPrompt = buildStepCPrompt({
      rows: { adrRows: [], suspectRows: [], concomRows: [] },
      officialContext: '[Step B]',
      reportConfig: DEFAULT_REPORT_CONFIG,
    });
    expect(stepCPrompt).toContain('내부 원문 스팬 ID를 절대 적지 않는다');

    const rawEmr = [
      '2026-11-01 외래경과\n- 합성약 A 10mg 투여 시작\n',
      ...Array.from({ length: 220 }, (_, idx) => `2026-11-02 경과기록 ${idx + 1}: 정상 활력징후 BP 120/80 mmHg.\n`),
      '2026-11-05 외래경과\n- 합성약 A 투여 후 발진 발생, 중단 후 호전됨.\n',
    ].join('');
    const result = await runLongEmrPipeline({
      rawEmr,
      caseId: 'synth_strip_span_leak',
      reportConfig: DEFAULT_REPORT_CONFIG,
      enableChunkMap: false,
      callAi: async (_prompt, meta) => {
        if (meta.stage === 'extract') {
          return JSON.stringify({
            adrRows: [{ term: '발진', startDate: '2026-11-05', outcome: '회복됨', evidenceSpans: [{ spanId: 'S0222', quote: '발진 발생' }] }],
            suspectRows: [{ drug: '합성약 A', startDate: '2026-11-01', action: '투여중지', evidenceSpans: [{ spanId: 'S0001', quote: '합성약 A 10mg 투여 시작' }] }],
            concomRows: [],
            pairEvals: [{ term: '발진', drug: '합성약 A' }],
          });
        }
        return JSON.stringify({
          opinion: '합성약 A 투여 후 발진이 발생하였고 (S0222), 과거 경과는 제외하였다 [S0001, S0002].',
          causality: { who: 'Probable (상당히 확실함)' },
        });
      },
    });
    expect(result.opinion).not.toMatch(/[\(\[]\s*S\d{3,6}/);
    expect(result.opinion).toContain('합성약 A 투여 후 발진이 발생하였고, 과거 경과는 제외하였다.');
  });
});
