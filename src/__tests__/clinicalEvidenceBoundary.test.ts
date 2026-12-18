import { describe, expect, test } from 'vitest';
import { createBlankCase, DEFAULT_REPORT_CONFIG } from '../data/seedCases';
import type { AdrCase, AdrRow, SuspectRow } from '../types/adr';
import { DEFAULT_WRITING_SETTINGS } from '../utils/a4Writing';
import { indexEmrLocal } from '../domain/emrIndex/index';
import { verifySpanConTextGuard } from '../domain/verification/spanGuard';
import { dropV1BlockedRows, normalizeStepAExtraction } from '../workspace/ai/longEmrPipelineSupport';
import { mergeStepARepair } from '../workspace/ai/repairMerge';
import { runLongEmrPipeline } from '../workspace/ai/longEmrPipeline';
import { prepareReviewedCase } from '../workspace/reviewResult';
import { applyCaseCausalityFromFacts } from '../workspace/caseCausality';
import {
  hasObjectiveSevereEvidence,
  hasObjectiveSevereEvidenceForTerm,
  reconcileAdrSeverity,
} from '../domain/evalChecklist';
import { applyReviewCausalityGuardrails } from '../workspace/ai/reviewCausalityGuard';
import { reconcileOpinionCausality } from '../domain/evalChecklistOpinion';
import { buildReportSystemPrompt } from '../utils/chatPrompt';
import { buildStepAPrompt, buildStepCPrompt } from '../utils/promptStages';
import { verifyNumericFormulationGuard } from '../domain/verification/numericGuard';
import { deriveClinicalFactsForPair } from '../domain/temporalFacts';
import { deriveSaeStatus } from '../constants/ctcaeGuideline';
import { reconcileOpinionSeverity } from '../domain/evalChecklist';

const adrRow = (over: Partial<AdrRow> = {}): AdrRow => ({
  term: '국소 가려움', meddra: '', startDate: '', endDate: '', timeNote: '',
  outcome: '회복됨', sae: '비중대', action: '', ...over,
});

const suspectRow = (over: Partial<SuspectRow> = {}): SuspectRow => ({
  drug: '라온정', kpicQuery: '', dose: '', doseNote: '', freq: '', interval: '',
  startDate: '', endDate: '', indication: '', meddraCode: '', action: '',
  rechallenge: '모름', lot: '', ...over,
});

const makeCase = (detail: string, over: Partial<AdrCase> = {}): AdrCase => ({
  ...createBlankCase(),
  id: 'synthetic_boundary',
  isBlank: false,
  rawEmr: detail,
  detail,
  adrRows: [adrRow()],
  suspectRows: [suspectRow()],
  ...over,
});

async function reviewedSae(detail: string, term = '국소 가려움'): Promise<string> {
  const working = makeCase(detail, { adrRows: [adrRow({ term })] });
  const next = await applyCaseCausalityFromFacts(working, 'clinical', DEFAULT_REPORT_CONFIG, undefined, { recomputePairs: true });
  const reviewed = prepareReviewedCase(next, [], '2026-12-18T00:00:00.000Z', '2026-12-18');
  return reviewed.adrRows[0].sae;
}

describe('R15 중대성 자동 상향은 이상사례와 연결된 공식 근거만 인정한다', () => {
  const base = '라온정 복용 직후 경미한 국소 가려움 발생. 처치 없이 10분 이내 소실.';

  test('계획된 재입원·무관한 수술 재입원은 중대로 올리지 않는다', async () => {
    const plan = `${base}\n별개 백내장 수술을 위해 다음 달 재입원 예정.`;
    const unrelated = `${base}\n가려움과 무관한 백내장 수술로 재입원함.`;
    const otherCause = `${base}\n백내장 수술로 재입원함.`;

    expect(hasObjectiveSevereEvidence(plan)).toBe(false);
    expect(hasObjectiveSevereEvidence(unrelated)).toBe(false);
    expect(hasObjectiveSevereEvidenceForTerm(plan, '국소 가려움', 1)).toBe(false);
    expect(hasObjectiveSevereEvidenceForTerm(unrelated, '국소 가려움', 1)).toBe(false);
    expect(hasObjectiveSevereEvidenceForTerm(otherCause, '국소 가려움', 1)).toBe(false);

    expect(await reviewedSae(base)).toBe('비중대');
    expect(await reviewedSae(base + '\n재입원 없음.')).toBe('비중대');
    expect(await reviewedSae(plan)).toBe('비중대');
    expect(await reviewedSae(unrelated)).toBe('비중대');
    expect(await reviewedSae(otherCause)).toBe('비중대');
  });

  test('이상사례와 연결된 재입원과 기존 ANC·연장 근거는 중대로 올린다', async () => {
    const linked = '라온정 투여 후 전신 발진 발생. 발진 치료를 위해 재입원함.';
    expect(hasObjectiveSevereEvidence(linked)).toBe(true);
    expect(hasObjectiveSevereEvidenceForTerm(linked, '전신 발진', 1)).toBe(true);
    expect(await reviewedSae(linked, '전신 발진')).toBe('중대 (입원/연장)');

    expect(hasObjectiveSevereEvidence('이상반응으로 입원 기간이 3일 연장되었다.')).toBe(true);
    expect(hasObjectiveSevereEvidence('합성약 B 복용 중 ANC 318로 감소하여 투약을 중단하고 역격리 및 G-CSF 치료를 시행하였다.')).toBe(true);
    expect(reconcileAdrSeverity(makeCase(
      '합성약 B 복용 중 ANC 318로 감소하여 투약을 중단하고 역격리 및 G-CSF 치료를 시행하였다.',
      { adrRows: [adrRow({ term: '호중구감소증', outcome: '회복됨' })] },
    )).adrRows[0].sae).toBe('중대 (의학적으로 중요)');
  });

  test('의심·예정·가족력·타 원인 입원은 제외하고 실제 입원 표현은 인정한다', () => {
    const doubtful = [
      '라온정 복용 후 가려움 발생. 무과립구증 의심되어 검사 중.',
      '라온정 복용 후 가려움 발생. 역격리 예정.',
      '라온정 복용 후 가려움 발생. 어머니 입원 연장.',
      '라온정 복용 후 가려움 발생. 당뇨 조절 위해 다음 주 재입원 예정.',
    ];
    for (const detail of doubtful) {
      expect(hasObjectiveSevereEvidenceForTerm(detail, '국소 가려움', 1), detail).toBe(false);
      expect(reconcileAdrSeverity(makeCase(detail)).adrRows[0].sae, detail).toBe('비중대');
    }
    expect(hasObjectiveSevereEvidence('2026-05-10 입원함.')).toBe(true);
    expect(deriveSaeStatus([{ sae: '비중대 (입원 아님)' }])).toBe('non-serious');
    expect(reconcileOpinionSeverity(
      '[중대한 이상사례] 발진이 발생하여 입원 치료 후 퇴원함.',
      makeCase('발진이 발생하여 입원 치료 후 퇴원함.'),
    )).toContain('[중대한 이상사례]');
  });
});

describe('R24 원보고자 평가·변경 이력·근거 괄호를 보존한다', () => {
  const base = createBlankCase();
  const pair = {
    id: 'synthetic', drug: '합성약', term: '발진', who: 'Probable',
    kor: '미평가', naranjo: '미평가', ctcae: '미평가', sae: '비중대', outcome: '',
  };
  const guard = (opinion: string, who = 'Probable') => {
    const working: AdrCase = {
      ...base,
      isBlank: false,
      id: 'syn',
      opinion,
      evalSummary: {
        ...base.evalSummary,
        who, kor: '미평가', naranjo: '미평가',
        pairEvals: [{ ...pair, who }],
      },
    };
    const warnings = new Set<string>();
    const result = applyReviewCausalityGuardrails(working, [], warnings);
    return { opinion: result.working.opinion, conflicts: result.conflicts, warnings: warnings.size };
  };

  test('원보고자 평가와 초기·최종 변경 이력은 최종 등급으로 덮어쓰지 않는다', () => {
    const reported = guard('원보고자는 WHO-UMC Possible로 평가했다. 추가 기록 검토 후 최종 WHO-UMC Probable로 평가한다.');
    expect(reported.opinion).toContain('원보고자는 WHO-UMC Possible로 평가했다');
    expect(reported.opinion).toContain('최종 WHO-UMC Probable로 평가한다');

    const interim = '초기 WHO-UMC Possible에서 재검토 후 WHO-UMC Probable로 변경했다.';
    expect(guard(interim).opinion).toBe(interim);

    const reverse = guard('원보고자는 WHO-UMC Probable로 평가했다. 재검토 후 최종 WHO-UMC Possible로 평가한다.', 'Possible');
    expect(reverse.opinion).toContain('원보고자는 WHO-UMC Probable로 평가했다');
    expect(reverse.opinion).toContain('최종 WHO-UMC Possible로 평가한다');

    const ownWords = '원보고자는 관련 가능성이 있다고 진술했다. 추가 기록 검토 후 최종 WHO-UMC Probable로 평가한다.';
    expect(guard(ownWords).opinion).toBe(ownWords);
  });

  test('현재 최종 판정 문장은 동기화하되 근거 괄호는 등급명으로 바꾸지 않는다', () => {
    expect(guard('최종 판정은 WHO-UMC Possible이다.').opinion).toContain('최종 판정은 WHO-UMC Probable이다.');
    const agrees = '추가 기록 검토 후 최종 WHO-UMC Probable로 평가한다.';
    expect(guard(agrees).opinion).toBe(agrees);

    const evidenceParen = 'WHO-UMC Probable (재투여 후 같은 증상이 반복됨)로 평가한다.';
    expect(guard(evidenceParen).opinion).toBe(evidenceParen);

    const mismatch = reconcileOpinionCausality(
      'WHO-UMC Probable (재투여 후 같은 증상이 반복됨)로 평가한다.',
      { ...base.evalSummary, who: 'Possible (가능함)', kor: '미평가', naranjo: '미평가', pairEvals: [] },
    );
    expect(mismatch.opinion).toContain('WHO-UMC Possible');
    expect(mismatch.opinion).toContain('(재투여 후 같은 증상이 반복됨)');

    const labelParen = reconcileOpinionCausality(
      '합성약 A 투여 후 발진은 Possible (확실함)로 평가합니다.',
      { ...base.evalSummary, who: 'Possible (가능함)', kor: '4점 (Possible)', naranjo: '4점 (Possible)', pairEvals: [] },
      { apply: true },
    );
    expect(labelParen.opinion).toContain('Possible (가능함)');

    const reporterInParen = guard('WHO-UMC 기준상 Probable (원보고자 평가는 Possible)로 판단함.');
    expect(reporterInParen.opinion).toBe('WHO-UMC 기준상 Probable (원보고자 평가는 Possible)로 판단함.');
    const conditional = guard('WHO-UMC Probable로 평가하기는 어렵다.');
    expect(conditional.opinion).toBe('WHO-UMC Probable로 평가하기는 어렵다.');
  });

  test('who가 미평가여도 한국형 점수 불일치는 동기화한다', () => {
    const result = reconcileOpinionCausality(
      '한국형 5점 (Possible)으로 평가하였다.',
      { ...base.evalSummary, who: '미평가', kor: '12점 (Certain)', naranjo: '미평가', pairEvals: [] },
      { apply: true },
    );
    expect(result.opinion).toContain('한국형 12점 (Certain)');
  });

  test('다중 쌍 선택 적용도 원보고자 문장과 근거 괄호를 보존한다', () => {
    const summary = {
      ...base.evalSummary,
      who: 'Possible (가능함)',
      kor: '4점 (Possible)',
      naranjo: '4점 (Possible)',
      pairEvals: [
        { id: 'p1', term: '발진', drug: '합성약 A', who: 'Possible (가능함)', kor: '4점 (Possible)', naranjo: '4점 (Possible)', ctcae: 'G1', sae: '비중대', outcome: '' },
        { id: 'p2', term: '두통', drug: '합성약 B', who: 'Certain (확실함)', kor: '13점 (Certain)', naranjo: '9점 (Definite)', ctcae: 'G1', sae: '비중대', outcome: '' },
      ],
    };
    const opinion = '원보고자는 합성약 A 발진을 WHO-UMC Certain(재투여 후 재발)로 평가했다.';
    const result = reconcileOpinionCausality(opinion, summary, { apply: true });
    expect(result.opinion).toBe(opinion);
  });
});

describe('V1 근거 연결·부분 인용·문장 경계·수리 보존', () => {
  const dose = '09:00 라온정 투여 완료.';
  const rash = '10:00 전신 발진 발생.';
  const stop = '09:05 가람정 투여 보류.';

  test('스팬 ID 없는 부분 인용도 원문 문장의 부정·보류 문맥을 적용한다', () => {
    const negated = verifySpanConTextGuard({
      adrRows: [{ term: '전신 발진', evidenceSpans: [{ quote: '전신 발진' }] }],
      sourceText: '10:00 전신 발진 없음.',
    });
    expect(negated.violations.some((item) => item.code === 'V1' && item.severity === 'error')).toBe(true);

    const held = verifySpanConTextGuard({
      suspectRows: [{ drug: '가람정', evidenceSpans: [{ quote: '가람정' }] }],
      sourceText: '09:05 가람정 투여 보류.',
    });
    expect(held.violations.some((item) => item.code === 'V1' && item.severity === 'error')).toBe(true);

    const noSource = verifySpanConTextGuard({
      adrRows: [{ term: '전신 발진', evidenceSpans: [{ quote: '전신 발진' }] }],
    });
    expect(noSource.violations.some((item) => item.code === 'V1' && item.severity === 'error')).toBe(true);

    const notObserved = verifySpanConTextGuard({
      adrRows: [{ term: '발진', evidenceSpans: [{ quote: '발진' }] }],
      sourceText: '발진 관찰되지 않음.',
    });
    expect(notObserved.violations.some((item) => item.code === 'V1' && item.severity === 'error')).toBe(true);
  });

  test('다른 약의 보류 문장은 대상 약의 활성 인용을 가리지 않는다', () => {
    const detail = '09:00 라온정 복용 중. 09:05 가람정 투여 보류.';
    const doc = indexEmrLocal(detail, 'syn_other_held', { referenceDate: '2026-12-18' });
    const span = doc.spans.find((item) => item.rawExcerpt.includes('라온정 복용 중'));
    expect(span).toBeTruthy();
    const result = verifySpanConTextGuard({
      suspectRows: [{ drug: '라온정', evidenceSpans: [{ spanId: span!.spanId, quote: '09:00 라온정 복용 중.' }] }],
      spans: doc.spans,
      annotations: doc.annotations,
      sourceText: detail,
    });
    expect(result.violations.some((item) => item.code === 'V1' && item.severity === 'error')).toBe(false);
  });

  test('다른 약 문장을 인용한 의심약 행은 대상 결속 오류로 막는다', () => {
    const detail = [dose, stop, rash].join('\n\n');
    const doc = indexEmrLocal(detail, 'syn_wrong_target', { referenceDate: '2026-12-18' });
    const doseSpan = doc.spans.find((span) => span.rawExcerpt.includes(dose));
    expect(doseSpan).toBeTruthy();
    const rows = {
      adrRows: [],
      suspectRows: [{ drug: '가람정', evidenceSpans: [{ spanId: doseSpan!.spanId, quote: dose }] }],
      concomRows: [],
      pairEvals: [],
      questions: [],
    } as unknown as ReturnType<typeof normalizeStepAExtraction>;
    const result = verifySpanConTextGuard({
      ...rows,
      spans: doc.spans,
      annotations: doc.annotations,
      sourceText: detail,
    });
    expect(result.violations.some((item) => item.code === 'V1' && item.severity === 'error')).toBe(true);
    expect(dropV1BlockedRows(rows, result.violations).suspectRows).toHaveLength(0);
  });

  test('다른 문장·줄의 부정어가 인용한 양성 문장을 삭제하지 않는다', () => {
    const detail = '10:00 전신 발진 뚜렷함.\n10:05 호흡곤란 없음.';
    const doc = indexEmrLocal(detail, 'syn_wording_neighbor', { referenceDate: '2026-12-18' });
    const rashSpan = doc.spans.find((span) => span.rawExcerpt.includes('전신 발진 뚜렷함'));
    expect(rashSpan).toBeTruthy();
    const rows = {
      adrRows: [{ term: '전신 발진', evidenceSpans: [{ spanId: rashSpan!.spanId, quote: '10:00 전신 발진 뚜렷함.' }] }],
      suspectRows: [],
      concomRows: [],
      pairEvals: [],
      questions: [],
    } as unknown as ReturnType<typeof normalizeStepAExtraction>;
    const result = verifySpanConTextGuard({
      ...rows,
      spans: doc.spans,
      annotations: doc.annotations,
      sourceText: detail,
    });
    expect(result.violations.filter((item) => item.code === 'V1')).toHaveLength(0);
    expect(dropV1BlockedRows(rows, result.violations).adrRows).toHaveLength(1);
  });

  test('같은 스팬 ID의 다른 인용 행은 수리 대상으로 오인하지 않고 정상 행을 보존한다', () => {
    const detail = [dose, '09:05 라온정 투여 보류.', '', rash].join('\n');
    const doc = indexEmrLocal(detail, 'syn_same_span', { referenceDate: '2026-12-18' });
    const ref = (quote: string) => {
      const span = doc.spans.find((item) => item.rawExcerpt.includes(quote));
      if (!span) throw new Error(`quote not indexed: ${quote}`);
      return { spanId: span.spanId, quote };
    };
    expect(ref(dose).spanId).toBe(ref('09:05 라온정 투여 보류.').spanId);
    const initial = normalizeStepAExtraction({
      suspectRows: [
        { drug: '라온정', evidenceSpans: [ref(dose)] },
        { drug: '라온정', evidenceSpans: [ref('09:05 라온정 투여 보류.')] },
      ],
      adrRows: [{ term: '전신 발진', evidenceSpans: [ref(rash)] }],
    });
    const violation = {
      code: 'V1' as const,
      severity: 'error' as const,
      message: '보류 문맥',
      rowKey: '라온정',
      spanId: ref(dose).spanId,
      details: { rowKind: 'suspect', quote: '09:05 라온정 투여 보류.' },
    };
    const repaired = mergeStepARepair(initial, normalizeStepAExtraction({ suspectRows: [], adrRows: [] }), {
      suspectRows: [],
      adrRows: [],
    }, [violation]);
    expect(repaired.suspectRows.map((row) => row.evidenceSpans?.[0]?.quote)).toEqual([
      dose,
      '09:05 라온정 투여 보류.',
    ]);
    const v1 = verifySpanConTextGuard({
      ...initial,
      spans: doc.spans,
      annotations: doc.annotations,
      sourceText: detail,
    });
    const final = dropV1BlockedRows(repaired, v1.violations);
    expect(final.suspectRows.map((row) => row.evidenceSpans?.[0]?.quote)).toEqual([dose]);
  });

  test('장문 리뷰에서 인접 줄 부정어 때문에 정상 이상반응 행이 사라지지 않는다', async () => {
    const detail = '10:00 전신 발진 뚜렷함.\n10:05 호흡곤란 없음.';
    const rawEmr = detail + '\n\n' + Array.from(
      { length: 270 },
      (_, i) => `안내 ${i + 1}번 병동 공용시설 운영 안내문 및 편의시설 위치 확인.\n`,
    ).join('');
    const caseId = 'syn_boundary_pipeline';
    const doc = indexEmrLocal(rawEmr, caseId, { referenceDate: '2026-12-18' });
    const span = doc.spans.find((item) => item.rawExcerpt.includes('10:00 전신 발진 뚜렷함.'));
    if (!span) throw new Error('span not indexed');
    const src = {
      adrRows: [{ term: '전신 발진', startDate: '', endDate: '', outcome: '알 수 없음', meddra: '', sae: '', timeNote: '', action: '', evidenceSpans: [{ spanId: span.spanId, quote: '10:00 전신 발진 뚜렷함.' }] }],
      suspectRows: [{ drug: '라온정', startDate: '', endDate: '', rechallenge: '모름', interval: '', freq: '', action: '', indication: '', dose: '', doseNote: '', kpicQuery: '', meddraCode: '', lot: '', evidenceSpans: [{ spanId: span.spanId, quote: '10:00 전신 발진 뚜렷함.' }] }],
      concomRows: [],
      pairEvals: [],
      questions: [],
    };
    const result = await runLongEmrPipeline({
      rawEmr, caseId, doc, policy: 'clinical', reportConfig: DEFAULT_REPORT_CONFIG,
      writingSettings: DEFAULT_WRITING_SETTINGS, referenceDate: '2026-12-18', skipLiterature: true, evidence: [],
      callAi: async (_prompt, ctx) => {
        if (ctx.stage === 'opinion') return JSON.stringify({ opinion: '기록 검토.' });
        return JSON.stringify({ ...src, suspectRows: [] });
      },
    });
    expect(result.violations.filter((item) => item.code === 'V1' && item.severity === 'error')).toHaveLength(0);
    expect(result.rows.adrRows).toHaveLength(1);
  });
});

describe('복합 EMR 보고 원칙과 평가 경계 프롬프트', () => {
  test('리뷰·장문 프롬프트가 원보고자 평가 구분·대체원인·반증·질문 억제·참고자료 경계를 요구한다', () => {
    const base = createBlankCase();
    const review = buildReportSystemPrompt({
      history: '', scope: 'review', reportConfig: DEFAULT_REPORT_CONFIG,
      userRefs: [], pathBCases: [], curCase: { ...base, detail: '합성약 A 투여 후 발진.' },
    });
    expect(review).toContain('원보고자');
    expect(review).toMatch(/대체\s*원인/);
    expect(review).toMatch(/반증/);
    expect(review).toMatch(/한\s*번/);
    expect(review).toContain('고정 답안');

    const stepA = buildStepAPrompt({ spans: [], annotations: [] });
    expect(stepA).toContain('원보고자');
    expect(stepA).toMatch(/대체\s*원인/);
    expect(stepA).toMatch(/반증/);
    const stepC = buildStepCPrompt({
      rows: { adrRows: [], suspectRows: [], concomRows: [] },
      officialContext: '',
      reportConfig: DEFAULT_REPORT_CONFIG,
      clinicalReasoning: { alternatives: '대체 원인 검토', limitations: '진술만 있음' },
    });
    expect(stepC).toContain('대체 원인 검토');
    expect(stepC).toContain('원보고자');
  });

  test('V3 단위 공백·한국어 날짜 정규화는 허용하고 원문에 없는 수치·날짜는 막는다', () => {
    const clean = verifyNumericFormulationGuard({
      rawText: '2026년 5월 7일 합성약 A 10 mg 복용 시작. AST 30.',
      opinion: '2026-05-07 합성약 A 10mg 복용 시작, AST 30 확인.',
    });
    expect(clean.violations).toHaveLength(0);
    const fabricated = verifyNumericFormulationGuard({
      rawText: '2026-05-01 합성약 A 10mg 복용 시작.',
      opinion: 'AST 999 상승, 2026년 5월 9일 발생.',
    });
    expect(fabricated.violations.some((item) => item.message.includes('AST'))).toBe(true);
    expect(fabricated.violations.some((item) => item.message.includes('2026-05-09'))).toBe(true);
  });

  test('대체원인 배제 불가 표현을 배제로 오인하지 않는다', () => {
    const c = makeCase('라온정 복용 후 발진 발생. 다른 원인은 배제하지 못했다.', {
      adrRows: [adrRow({ term: '발진' })],
      suspectRows: [suspectRow({ action: '투여중지' })],
    });
    const facts = deriveClinicalFactsForPair(c, c.adrRows[0], c.suspectRows[0]);
    expect(facts.nonDrugExplain).not.toBe(false);
  });
});
