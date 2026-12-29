import { describe, expect, test } from 'vitest';
import { createBlankCase, DEFAULT_REPORT_CONFIG } from '../data/seedCases';
import { buildDynamicConditions } from '../domain/evalChecklist';
import { applyCaseCausalityFromFacts } from '../workspace/caseCausality';
import { buildStepAPrompt, buildStepCPrompt } from '../utils/promptStages';
import { normalizeStepAExtraction, parseStepCReply } from '../workspace/ai/longEmrPipelineSupport';
import { buildParsedReview } from '../workspace/ai/reviewReplySpans';
import { applyReviewResponse } from '../workspace/reviewResult';
import { reviewClarificationNotices } from '../workspace/reviewSnapshot';
import type { ClinicalFactsPayload } from '../services/tauri/clinical';

const nullTemporalFacts: ClinicalFactsPayload = {
  temporalOk: null,
  temporalState: 'missing_supplementable',
  dechallengeImproved: true,
  priorExposureAdr: null,
  concomCanExplain: false,
  nonDrugExplain: false,
  labelStatus: 'known',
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
};

describe('변동 조건 상자는 표시 등급과 일치한다 (#240-2)', () => {
  test('표시 등급이 Probable이면 temporalOk이 null이어도 현재 Conditional 조건을 만들지 않는다', () => {
    const c = createBlankCase();
    c.evalSummary.who = 'Probable (상당히 확실함)';
    const conditions = buildDynamicConditions(c, nullTemporalFacts, 'Probable (상당히 확실함)');
    expect(conditions.some((item) => item.tip.includes('Conditional'))).toBe(false);
    expect(conditions.some((item) => item.term.includes('동일 약물 재투여 후 재발 확인'))).toBe(true);
    expect(conditions.filter((item) => item.term.includes('재투여'))).toHaveLength(1);
  });

  test('applyCaseCausalityFromFacts는 예전 Conditional 변동 조건을 표시 등급(Probable) 기준으로 갱신한다', async () => {
    const base = createBlankCase();
    const doc = {
      ...base,
      id: 'synth_cond_sync',
      isBlank: false,
      detail: '2026-09-08 09:00경 합성약 A 투여. 09:30경 발진 발생 후 중단, 호전.',
      adrRows: [{ term: '발진', meddra: '', startDate: '2026-09-08', endDate: '', timeNote: '', outcome: '회복중', sae: '비중대', action: '' }],
      suspectRows: [{ drug: '합성약 A', kpicQuery: '', dose: '1', doseNote: '10mg', freq: '1', interval: '1', startDate: '2026-09-08', endDate: '', indication: '합성질환', meddraCode: '', action: '투여중지', rechallenge: '모름', lot: '' }],
      evalSummary: {
        ...base.evalSummary,
        who: 'Probable (상당히 확실함)',
        conditions: [{
          term: '추가 차트·질의로 발현일이 투약 시작 이후로 확인됨',
          tip: '현재 Conditional (평가곤란) · 미충족: 발현일과 투약 시작일의 명시적 선후관계',
          result: 'Possible (가능함)',
        }],
        pairEvals: [{
          id: 'p1',
          term: '발진',
          drug: '합성약 A',
          who: 'Probable (상당히 확실함)',
          aiWho: 'Probable (상당히 확실함)',
          kor: '9점 (Probable)',
          naranjo: '6점 (Probable)',
          ctcae: 'CTCAE 미평가 · 비중대',
          sae: '비중대',
          outcome: '회복중',
          source: 'ai' as const,
        }],
      },
    };
    const next = await applyCaseCausalityFromFacts(doc, 'clinical', DEFAULT_REPORT_CONFIG);
    expect(next.evalSummary.conditions.some((item) => item.tip.includes('Conditional'))).toBe(false);
  });
});

describe('장문 분해 파이프라인 프롬프트·필드 연결 (추가 발견 3건 + #239)', () => {
  test('Step A 프롬프트는 title, weight/height/ward/reportDate/reporter와 공유 약물 규칙을 포함한다', () => {
    const prompt = buildStepAPrompt({
      spans: [{
        spanId: 'S0001', sourceId: 'src', caseId: 'c', seq: 1, parentId: null, nodeLevel: 0,
        docType: 'outpatient', sectionKind: 'note', charStart: 0, charEnd: 10, lineStart: 1, lineEnd: 1,
        rawExcerpt: '합성 원문 스팬', startsDoc: true,
      }],
    });
    expect(prompt).toContain('"title":""');
    expect(prompt).toContain('"height":""');
    expect(prompt).toContain('"weight":""');
    expect(prompt).toContain('"ward":""');
    expect(prompt).toContain('"reportDate":""');
    expect(prompt).toContain('"reporter":""');
    expect(prompt).toContain('지참약');
    expect(prompt).toContain('전처치');
    expect(prompt).toContain('진단명·기저질환·처방 맥락');
  });

  test('Step C 프롬프트는 CTCAE 활성화 시 CTCAE v6.0 지시와 필드를 포함하고 비활성화 시 제외한다', () => {
    const onPrompt = buildStepCPrompt({
      rows: { adrRows: [], suspectRows: [], concomRows: [] },
      officialContext: '',
      reportConfig: DEFAULT_REPORT_CONFIG,
    });
    expect(onPrompt).toContain('중증도(CTCAE)는 NCI CTCAE v6.0');
    expect(onPrompt).toContain('"ctcaeReason"');

    const offConfig = {
      ...DEFAULT_REPORT_CONFIG,
      evalTools: { who: true, kor: true, naranjo: true, ctcae: false },
    };
    const offPrompt = buildStepCPrompt({
      rows: { adrRows: [], suspectRows: [], concomRows: [] },
      officialContext: '',
      reportConfig: offConfig,
    });
    expect(offPrompt).not.toContain('중증도(CTCAE)는 NCI CTCAE v6.0');
    expect(offPrompt).not.toContain('"ctcaeReason"');
  });

  test('normalizeStepAExtraction → parseStepCReply → buildParsedReview가 title, ctcae/ctcaeReason, questions: []를 보존한다', () => {
    const rows = normalizeStepAExtraction({
      title: '합성약 A · 발진',
      patient: { dept: '합성내과', dx: '합성질환', weight: '65kg', height: '170cm', ward: '10병동' },
      adrRows: [{ term: '발진', startDate: '2026-09-08', endDate: '', outcome: '회복됨', sae: '비중대', action: '' }],
      drugRows: [{ drug: '합성약 A 10mg', role: 'suspect', reported: '예', causeBasis: '투여 중 발진', dose: '1', doseNote: '10mg', freq: '1', interval: '1', startDate: '2026-09-08', endDate: '', indication: '합성질환', action: '투여중지', rechallenge: '재투여함 - 결과 모름' }],
      pairEvals: [{ term: '발진', drug: '합성약 A 10mg' }],
      questions: [],
    });
    expect(rows.title).toBe('합성약 A · 발진');
    expect(rows.questions).toEqual([]);

    const stepC = parseStepCReply(JSON.stringify({
      pairs: [{ term: '발진', drug: '합성약 A 10mg', who: 'Probable (상당히 확실함)', ctcae: 'CTCAE G1' }],
      who: 'Probable (상당히 확실함)',
      ctcae: 'CTCAE G1',
      ctcaeReason: '발진 경증으로 관찰만 시행함',
      opinion: '합성 검토의견입니다.',
    }));
    expect(stepC.aiCtcae).toBe('CTCAE G1');
    expect(stepC.aiCtcaeReason).toBe('발진 경증으로 관찰만 시행함');

    const parsed = buildParsedReview({
      ok: true,
      mode: 'decomposed',
      rows,
      opinion: stepC.opinion,
      aiWho: stepC.aiWho,
      aiCtcae: stepC.aiCtcae,
      aiCtcaeReason: stepC.aiCtcaeReason,
      aiPairs: stepC.aiPairs,
      timeline: [],
      mapCalls: 0,
      extractCalls: 1,
      repairCalls: 0,
      opinionCalls: 1,
      llmCalls: 2,
      spans: [],
      annotations: [],
      pageIndex: [],
      compiledRules: { promptBlock: '', slots: [], conflicts: [], appliedRules: [] },
      evidence: [],
      ruleEval: { who: 'Possible (가능함)', kor: '8점 (Probable)', naranjo: '5점 (Probable)', ctcae: 'CTCAE 미평가 · 비중대' },
      violations: [],
      verification: [],
      repullContext: '',
      repullHits: [],
    } as unknown as Parameters<typeof buildParsedReview>[0]);

    expect(parsed?.data.title).toBe('합성약 A · 발진');
    expect(parsed?.data.questionsStatus).toBe('explicit_empty');
    expect(parsed?.data.causality?.ctcae).toBe('CTCAE G1');
    expect(parsed?.data.causality?.ctcaeReason).toBe('발진 경증으로 관찰만 시행함');

    const blank = createBlankCase();
    const applied = applyReviewResponse(blank, parsed!);
    expect(applied.working.title).toBe('합성약 A · 발진');
    expect(applied.working.evalSummary.ctcae).toBe('CTCAE G1');
    expect(applied.working.evalSummary.ctcaeReason).toBe('발진 경증으로 관찰만 시행함');
    expect(applied.working.evalSummary.ctcaeSource).toBe('ai');
    expect(reviewClarificationNotices({
      ...applied.working,
      clarificationCoverage: { review: { basis: 'b', status: 'explicit_empty' } },
    })).not.toContain('확인 질문 검토가 완전하지 않습니다.');

    const parsedWithoutTitle = buildParsedReview({
      ok: true,
      mode: 'decomposed',
      rows: { ...rows, title: undefined },
      opinion: stepC.opinion,
      aiWho: stepC.aiWho,
      aiPairs: stepC.aiPairs,
      timeline: [],
      mapCalls: 0,
      extractCalls: 1,
      repairCalls: 0,
      opinionCalls: 1,
      llmCalls: 2,
      spans: [],
      annotations: [],
      pageIndex: [],
      compiledRules: { promptBlock: '', slots: [], conflicts: [], appliedRules: [] },
      evidence: [],
      ruleEval: { who: 'Possible (가능함)', kor: '8점 (Probable)', naranjo: '5점 (Probable)', ctcae: 'CTCAE 미평가 · 비중대' },
      violations: [],
      verification: [],
      repullContext: '',
      repullHits: [],
    } as unknown as Parameters<typeof buildParsedReview>[0]);
    const withUserTitle = { ...createBlankCase(), title: '평가자가 직접 쓴 제목' };
    const kept = applyReviewResponse(withUserTitle, parsedWithoutTitle!);
    expect(kept.working.title).toBe('평가자가 직접 쓴 제목');
  });
});
