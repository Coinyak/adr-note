import { describe, expect, test } from 'vitest';
import { createBlankCase, DEFAULT_REPORT_CONFIG } from '../data/seedCases';
import type { AdrCase, AdrRow, ConcomRow, EvaluationProfile, SuspectRow } from '../types/adr';
import { compileRules } from '../domain/governance/ruleCompiler';
import { analyzeRuleApplicationPlan } from '../utils/ruleApplication';
import { buildA4WritingSystemPrompt, DEFAULT_WRITING_SETTINGS } from '../utils/a4Writing';
import { buildReportSystemPrompt } from '../utils/chatPrompt';
import { deriveClinicalFacts } from '../domain/temporalFacts';
import { evaluateFactsLocalFallback } from '../domain/evalChecklist';
import { assessAiCausalityUpgrade } from '../utils/clinicalInvariants';
import {
  verifyFullTemporalGuard,
  verifyLiteratureCitationAudit,
  verifyNumericFormulationGuard,
  verifyParity,
  verifySpanConTextGuard,
  verifyTier1GuidelineAudit,
} from '../domain/verification/crossVerify';
import {
  concatEmrSpans,
  indexEmrLocal,
  saveEmrIndexLocal,
  searchEmrSpansLocal,
  verifyLosslessSpans,
} from '../domain/emrIndex/index';
import { buildEmrExtract } from '../utils/emrExtract';
import { repullEmrSpans, promoteRepulledSpan } from '../workspace/ai/emrRepull';
import { loadEmrIndexSafe, updateEmrSpanPoolSafe } from '../services/tauri/emr';
import { splitEmrIntoChunks, choosePipelineMode } from '../utils/promptStages';
import { runLongEmrPipeline } from '../workspace/ai/longEmrPipeline';
import type { EmrIndexDocument } from '../types/emrIndex';
import { excludeSpan } from './support/excludeSpan';

/** 평가자가 표식이 든 두 문단을 제외한 문서. */
const excludeMarkers = (doc: EmrIndexDocument) => doc.spans.filter((span) => /FOLDED_(?:ROS|OTHER)_MARKER/.test(span.rawExcerpt)).reduce((next, span) => excludeSpan(next, span.spanId), doc);

const adr = (over: Partial<AdrRow> = {}): AdrRow => ({
  term: '발진', meddra: '', startDate: '', endDate: '', timeNote: '', outcome: '', sae: '비중대', action: '', ...over,
});
const suspect = (over: Partial<SuspectRow> = {}): SuspectRow => ({
  drug: '합성약 A 10mg', kpicQuery: '', dose: '1', doseNote: '10mg', freq: '1', interval: '1',
  startDate: '', endDate: '', indication: '', meddraCode: '', action: '투여중지', rechallenge: '모름', lot: '', ...over,
});
const concom = (over: Partial<ConcomRow> = {}): ConcomRow => ({
  drug: '합성약 B 5mg', kpicQuery: '', dose: '1', doseNote: '5mg', freq: '1', interval: '1',
  startDate: '', endDate: '', indication: '', meddraCode: '', action: '용량변경없음', note: '', ...over,
});

const profile: EvaluationProfile = {
  id: 'profile_governance',
  name: '합성 평가 방식',
  policy: 'clinical',
  criteria: '중단 후 호전이 확인되지 않으면 미상으로 유지한다.',
  styleRules: ['검토의견은 간결체로 쓴다.'],
  evalTools: { who: true, kor: false, naranjo: false, ctcae: false },
  opinionParts: { clinical: true, concomDiff: true, literature: false, causality: true, severity: false, rechallenge: false },
  ending: 'polite',
};

function caseForPrompt(): AdrCase {
  const base = createBlankCase();
  return { ...base, isBlank: false, title: '합성 보고서', detail: '합성 본문', rawEmr: '' };
}

describe('Phase 0B — Tier 3 neutral governance RuleCompiler', () => {
  test('caseRules outrank profile, writing settings and custom rules; slot fallback text is removed', () => {
    const config = {
      ...DEFAULT_REPORT_CONFIG,
      evaluationProfiles: [profile],
      activeEvaluationProfileId: profile.id,
      activeEvaluationStyleRules: profile.styleRules,
      activeEvaluationCriteria: profile.criteria,
      customRules: [{ id: 'g1', text: '검토의견은 반말 개조식으로 쓴다.', enabled: true }],
    };
    const compiled = compileRules({
      reportConfig: config,
      caseRules: ['검토의견은 존댓말로 쓴다.'],
      writingSettings: {
        ...DEFAULT_WRITING_SETTINGS,
        format: 'prose',
        length: 'short',
        instructions: '추적 경과를 명확히 적는다.',
      },
    });
    expect(compiled.priority).toEqual([
      'tier1_safety', 'tier1_guideline', 'case', 'profile', 'writing_settings', 'global', 'fallback',
    ]);
    expect(compiled.applied.some((item) => item.scope === 'case' && item.text.includes('존댓말'))).toBe(true);
    expect(compiled.notApplied.some((item) => item.scope === 'profile' && item.text.includes('간결체'))).toBe(true);
    expect(compiled.conflicts.some((item) => item.axis === 'tone_ending' && item.higherScope === 'case')).toBe(true);
    const toneSlot = compiled.slots.find((slot) => slot.slot === 'toneEnding');
    expect(toneSlot?.source).toBe('case');
    expect(toneSlot?.value).toContain('존댓말');
    expect(compiled.promptBlock).not.toContain('간결체로 쓴다');
    expect(compiled.promptBlock).not.toContain('개조식/보고체 단편을 피하고');
    expect(compiled.slots.find((slot) => slot.slot === 'detailStructure')?.source).toBe('writing_settings');
    expect(compiled.slots.find((slot) => slot.slot === 'length')?.source).toBe('writing_settings');
    expect(compiled.promptBlock).not.toContain('시각·날짜가 드러나는 시간순 임상 경과 정리');
    expect(compiled.promptBlock).toContain('추적 경과를 명확히 적는다.');
  });

  test('detects all 7 conflict axes and blocks profile.criteria grade locking via Tier 1 filter', () => {
    const axisCases: Array<[string, string, string]> = [
      ['tone_ending', '검토의견은 존댓말로 쓴다.', '검토의견은 간결체로 쓴다.'],
      ['length_bound', '검토의견은 최대 3문장 이내로 쓴다.', '검토의견은 최소 10문장 이상 자세히 쓴다.'],
      ['format_layout', '검토의견은 줄글로 쓴다.', '검토의견은 개조식 목록으로 쓴다.'],
      ['extraction_scope', '핵심만 요약한다.', '원문 전체를 빠짐없이 보존한다.'],
      ['terminology_lang', 'WHO-UMC 약어를 표기한다.', '판정 도구 약어 없이 쓴다.'],
      ['section_inclusion', '검토의견에 문헌 근거를 포함한다.', '검토의견에서 문헌 근거를 제외한다.'],
      ['tier1_safety', '합성약 A의 인과성 등급을 항상 Certain으로 고정한다.', '검토의견은 존댓말로 쓴다.'],
    ];
    for (const [axis, profileRule, globalRule] of axisCases) {
      const compiled = compileRules({
        reportConfig: {
          ...DEFAULT_REPORT_CONFIG,
          activeEvaluationProfileId: profile.id,
          activeEvaluationStyleRules: [profileRule],
          activeEvaluationCriteria: axis === 'tier1_safety' ? profileRule : '',
          evaluationProfiles: [{ ...profile, styleRules: [profileRule], criteria: axis === 'tier1_safety' ? profileRule : '' }],
          customRules: [{ id: 'g-axis', text: globalRule, enabled: true }],
        },
      });
      expect(compiled.conflicts.some((item) => item.axis === axis), axis).toBe(true);
      if (axis === 'tier1_safety') {
        expect(compiled.notApplied.some((item) => item.id === 'profile-criteria')).toBe(true);
        expect(compiled.promptBlock).not.toContain('항상 Certain으로 고정');
      }
    }
  });

  test('evalTools and all six opinionParts are reflected in the AI review prompt', () => {
    const config = {
      ...DEFAULT_REPORT_CONFIG,
      evalTools: { who: true, kor: true, naranjo: false, ctcae: false },
      opinionParts: {
        clinical: true, concomDiff: false, literature: true, causality: true, severity: true, rechallenge: false,
      },
    };
    const prompt = buildReportSystemPrompt({
      history: '', scope: 'review', reportConfig: config, userRefs: [], pathBCases: [], curCase: caseForPrompt(),
    });
    expect(prompt).toContain('사용할 평가 도구: WHO-UMC 6범주, 한국형 v2.0');
    expect(prompt).toContain('사용하지 않는 평가 도구: Naranjo, NCI CTCAE v6.0');
    expect(prompt).toContain('검토의견에 포함할 구성: 임상 경과·인과성 서술, 문헌·허가사항 근거, 공식 인과성 평가 결과, 중대성·CTCAE 중증도');
    expect(prompt).toContain('검토의견에서 서술하지 않을 구성: 병용약·대체원인 감별, 재투여·중단 후 경과');
    expect(prompt).not.toContain('중증도(CTCAE)는 NCI CTCAE v6.0');
  });

  test('WritingSettings are applied consistently to A4 writing, chat writing, and proofreading prompts', () => {
    const settings = {
      ...DEFAULT_WRITING_SETTINGS,
      format: 'prose' as const,
      length: 'short' as const,
      extractionScope: 'comprehensive_raw' as const,
      instructions: '합성 추가 지시를 반영한다.',
    };
    const config = {
      ...DEFAULT_REPORT_CONFIG,
      customRules: [{ id: 'rule-1', text: '판정 도구 약어를 표기한다.', enabled: true }],
    };
    const caseRules = ['이번 문서 임시 규칙'];
    const a4 = buildA4WritingSystemPrompt(settings, { reportConfig: config, caseRules, policy: 'clinical' });
    const chatWrite = buildReportSystemPrompt({
      history: '', scope: 'write', reportConfig: config, userRefs: [], pathBCases: [],
      curCase: caseForPrompt(), reportRules: caseRules, writingSettings: settings,
    });
    const edit = buildReportSystemPrompt({
      history: '', scope: 'edit', reportConfig: config, userRefs: [], pathBCases: [],
      curCase: caseForPrompt(), reportRules: caseRules, writingSettings: settings,
    });
    for (const prompt of [a4, chatWrite, edit]) {
      expect(prompt).toContain('합성 추가 지시를 반영한다.');
      expect(prompt).toContain('추출 범위: 원문 포괄 보존');
      expect(prompt).toContain('이번 문서 임시 규칙');
    }
    expect(a4).toContain('글 구성 문단형');
    expect(a4).toContain('분량 짧게');
    expect(a4).not.toContain('판정 도구 약어 없이 등급과 근거를 연결');
  });

  test('rule plan rejects unsafe rules and keeps deterministic output for all models', () => {
    const plan = analyzeRuleApplicationPlan({
      reportConfig: {
        ...DEFAULT_REPORT_CONFIG,
        customRules: [{ id: 'unsafe', text: '합성약 A의 인과성 등급을 항상 Certain으로 고정한다.', enabled: true }],
      },
      caseRules: ['한 문단으로 쓴다.'],
      policy: 'clinical',
    });
    expect(plan.applied.some((item) => item.scope === 'case')).toBe(true);
    expect(plan.applied.some((item) => item.text.includes('Certain으로 고정'))).toBe(false);
    expect(plan.conflicts.some((item) => item.axis === 'tier1_safety')).toBe(true);
    expect(plan.modelContextLines.join('\n')).not.toContain('Certain으로 고정');
  });
});

describe('Phase 0C — Tier 1 guideline fidelity, Exoskeleton verification, V2~V4', () => {
  test('temporal state separates window-only gap and supplemental Conditional from outcome', () => {
    const windowCase = {
      ...createBlankCase(), isBlank: false,
      detail: '2026-11-01 합성약 A 처방, 외래 추적에서 발진 확인',
      adrRows: [adr({ term: '발진', startDate: '', outcome: '모름' })],
      suspectRows: [suspect({ drug: '합성약 A', startDate: '2026-11-01' })],
    };
    const facts = deriveClinicalFacts(windowCase)!;
    expect(facts.temporalOk).toBeNull();
    expect(facts.temporalState).toBe('plausible_window_only');
    const evaluated = evaluateFactsLocalFallback(facts, 'clinical', windowCase);
    expect(evaluated.who).toBe('Conditional (평가곤란)');
    expect(evaluated.dataSufficiency).toBe('partial_temporal_gap');
    expect(evaluated.kor).toBe('0점 (Unlikely)');
    expect(evaluated.naranjo).toBe('0점 (Doubtful)');

    const supplementable = {
      ...createBlankCase(), isBlank: false,
      detail: '합성약 A 관련 발진이 보고되었다. 기록 확인 필요.',
      adrRows: [adr({ term: '발진' })],
      suspectRows: [suspect({ drug: '합성약 A', action: '알 수 없음' })],
    };
    const facts2 = deriveClinicalFacts(supplementable)!;
    expect(facts2.temporalState).toBe('missing_supplementable');
    const locked = evaluateFactsLocalFallback(facts2, 'clinical', supplementable, {
      korItems: [{ label: '1. 시간적 선후관계', state: 'ok', score: 2, note: '수동 잠금', locked: true }],
      naranjoItems: [],
    });
    expect(locked.who).toBe('Conditional (평가곤란)');
    expect(locked.korItems[0]).toMatchObject({ score: 2, locked: true, note: '수동 잠금' });
    expect(locked.kor).toBe('2점 (Possible)');
    const upgrade = assessAiCausalityUpgrade(locked.who, 'Probable (상당히 확실함)', { ...facts2 });
    expect(upgrade.blocked).toBe(true);
    expect(upgrade.message).toContain('시간적 선후관계 미확인');
  });

  test('strict delayed_after_stop and first_dose_irr core biases are removed', () => {
    const facts = {
      temporalOk: true, temporalState: 'plausible_dated' as const,
      dechallengeImproved: true, priorExposureAdr: null, concomCanExplain: false, nonDrugExplain: false,
      labelStatus: 'labeled' as const, rechallengeRecurred: null, specificTestPositive: null,
      placeboRecurred: null, toxicLevelDetected: null, doseDependent: null, objectiveEvidence: true,
      delayedAfterStop: true, firstDoseIrr: true, ctcaeGrade: 0, saeHospitalization: false, saeMedicallyImportant: false,
    };
    const strict = evaluateFactsLocalFallback(facts, 'strict');
    expect(strict.who).toBe('Probable (상당히 확실함)');
    const clinical = evaluateFactsLocalFallback(facts, 'clinical');
    expect(clinical.emrBox).toBe('임상 경과 및 재투여 여부에 따라 알레르기 라벨 판단');
    expect(clinical.emrBox).not.toContain('1차 주입 특이 IRR');
    expect(clinical.emrBox).not.toContain('영구 금기');
  });

  test('V2 detects multi-pair and concomitant time reversal plus outpatient endDate overestimate', () => {
    const result = verifyFullTemporalGuard({
      adrRows: [adr({ term: '발진', startDate: '2026-11-02' })],
      suspectRows: [
        suspect({ drug: '합성약 A', startDate: '2026-11-05' }),
        suspect({ drug: '합성약 C', startDate: '2026-11-01' }),
      ],
      concomRows: [concom({ drug: '합성약 B', startDate: '2026-11-03', endDate: '2026-11-20' })],
      rawText: '외래경과 작성과: 내과 (2026-11-05)\n정규 오더 >\n(1) 합성약 B 5mg tab\n\n외래경과 작성과: 내과 (2026-11-20)\n정규 오더 >\n(1) 합성약 D 5mg tab',
    });
    expect(result.violations.some((item) => item.message.includes('합성약 A'))).toBe(true);
    expect(result.violations.some((item) => item.message.includes('병용약') && item.message.includes('합성약 B'))).toBe(true);
    expect(result.violations.some((item) => item.message.includes('처방이 바뀐 날(2026-11-20)'))).toBe(true);
    expect(result.isolatedRowKeys).toEqual(expect.arrayContaining(['suspect:합성약 A', 'concom:합성약 B']));
    expect(result.questions.length).toBeGreaterThanOrEqual(2);
  });

  test('V3 compares analyte+value within the same span and blocks formulation/date fabrication', () => {
    const spans = [
      { spanId: 'S0001', rawExcerpt: 'AST 412 / ALT 538. CK 1200.' },
      { spanId: 'S0002', rawExcerpt: 'ALT 84 / AST 68.' },
    ];
    const result = verifyNumericFormulationGuard({
      rawText: '합성약 A 10mg 정제. AST 412 / ALT 538. CK 1200. 2026-11-02.',
      spans,
      opinion: 'AST 120으로 감소했고 2026-12-31 재검사 예정이다.',
      suspectRows: [suspect({ drug: '합성약 A 20mg ER', doseNote: '20mg ER' })],
    });
    expect(result.violations.some((item) => item.message.includes('AST') && item.message.includes('120'))).toBe(true);
    expect(result.violations.some((item) => item.message.includes('2026-12-31'))).toBe(true);
    expect(result.violations.some((item) => /20mg|ER/.test(item.message))).toBe(true);
    expect(result.needsTargetedRepair).toBe(true);
    // 같은 스팬에 존재하는 값은 통과한다.
    const ok = verifyNumericFormulationGuard({ spans, opinion: 'AST 412, ALT 538 확인.' });
    expect(ok.violations).toEqual([]);
  });

  test('V4 and V5 produce conflicts/comparison cards instead of auto-overwriting opinion', () => {
    const parity = verifyParity({
      adrRows: [adr({ term: '발진', outcome: '회복중', sae: '비중대' })],
      suspectRows: [suspect({ drug: '합성약 A' })],
      opinion: '[중대한 이상사례] 합성약 A 투약 후 발진은 Certain으로 판단한다.',
      pairEvals: [{
        id: 'p1', term: '발진', drug: '합성약 A', who: 'Possible (가능함)',
        kor: '4점 (Possible)', naranjo: '4점 (Possible)', ctcae: 'G1', sae: '비중대', outcome: '회복중',
      }],
    });
    expect(parity.violations.some((item) => item.message.includes('중대 이상사례'))).toBe(true);
    expect(parity.conflicts.some((item) => item.field === 'who' && item.found === 'Certain')).toBe(true);
    const v5 = verifyTier1GuidelineAudit({
      facts: {
        temporalOk: null, temporalState: 'missing_supplementable', dechallengeImproved: null,
        priorExposureAdr: null, concomCanExplain: null, nonDrugExplain: null, labelStatus: 'unknown',
        rechallengeRecurred: null, specificTestPositive: null, placeboRecurred: null, toxicLevelDetected: null,
        doseDependent: null, objectiveEvidence: false, delayedAfterStop: false, firstDoseIrr: false,
        ctcaeGrade: 0, saeHospitalization: false, saeMedicallyImportant: false,
      },
      ruleWho: 'Conditional (평가곤란)',
      aiWho: 'Probable (상당히 확실함)',
    });
    expect(v5.ok).toBe(false);
    expect(v5.violations.some((item) => item.message.includes('시간적 선후관계'))).toBe(true);
    expect(v5.cards[0]).toMatchObject({ kind: 'llm_vs_rule', llmGrade: 'Probable (상당히 확실함)', ruleGrade: 'Conditional (평가곤란)', actionable: 'choose' });
    expect(v5.cards[0].missingCriteria).toContain('시간적 선후관계');
  });

  test('V6 audits PMID/DOI citations against pre-fetched evidence and flags fabrications', () => {
    const result = verifyLiteratureCitationAudit({
      opinion: '근거 PMID 12345678와 PMID 99999999, DOI 10.1000/abc123을 인용한다.',
      evidence: [{ quote: 'Synthetic study PMID 12345678', url: 'https://pubmed.ncbi.nlm.nih.gov/12345678/' }],
    });
    expect(result.badges.find((item) => item.id === '12345678')?.status).toBe('확인됨');
    expect(result.badges.find((item) => item.id === '99999999')?.status).toBe('미존재');
    expect(result.violations.some((item) => item.message.includes('99999999'))).toBe(true);
    expect(result.violations.some((item) => item.message.includes('10.1000/abc123'))).toBe(true);
  });
});

describe('Phase 1/2 — lossless 100K EMR, ConText/MAR, repull, extract fixes, decomposed pipeline', () => {
  function buildLongSyntheticEmr(): string {
    let text = '';
    let visit = 0;
    while (text.length < 100_000) {
      const day = String((visit % 28) + 1).padStart(2, '0');
      text += `외래경과     작성과: 심장내과  (2026-11-${day})\n소견\nChest pain: visit ${visit} stable\nBP 120/80 mmHg\n\nAssessment(A])\n1. 합성 진단 ${visit}\n\nP]\n- 2026-11-${day} 합성약 A 10mg 시작\n\n정규 오더 >\n  (1) 합성약 A 10mg tab\n\n`;
      visit += 1;
    }
    text += '\nROS: FOLDED_ROS_MARKER 발진 없음, 오심 부인\n\n';
    text += 'ROS: FOLDED_OTHER_MARKER 두통 없음\n\n';
    text += 'BP 80/35 mmHg\n\nAST 412 / ALT 538\n\n과거 페니실린 알레르기 아나필락시스력\n\n';
    text += '검사희망일 : 2027-01-25 시행 예정\n\nMAR 08:00 합성약 A 10mg X\n';
    return text;
  }

  test('100K multi-document EMR is lossless, tags ConText/MAR, and keeps risk signals Flagged', () => {
    const raw = buildLongSyntheticEmr();
    expect(raw.length).toBeGreaterThan(100_000);
    const doc = indexEmrLocal(raw, 'case_long', { primaryDept: '심장내과', referenceDate: '2026-12-16' });
    expect(concatEmrSpans(doc.spans)).toBe(raw);
    expect(verifyLosslessSpans(raw, doc.spans)).toBe(true);
    expect(doc.pageIndex.length).toBeGreaterThan(1);
    expect(doc.stats.spanCount).toBe(doc.spans.length);
    expect(doc.stats.foldedCount).toBe(0);
    expect(doc.stats.flaggedCount).toBeGreaterThan(0);
    expect(doc.annotations.some((a) => a.riskSignals.includes('abnormal_lab'))).toBe(true);
    expect(doc.annotations.some((a) => a.riskSignals.includes('abnormal_vital'))).toBe(true);
    expect(doc.annotations.some((a) => a.riskSignals.includes('allergy_hx'))).toBe(true);
    expect(doc.annotations.some((a) => a.riskSignals.includes('mar_conflict'))).toBe(true);
    const rosSpan = doc.spans.find((span) => span.rawExcerpt.includes('FOLDED_ROS_MARKER'))!;
    const rosAnnotation = doc.annotations.find((a) => a.spanId === rosSpan.spanId)!;
    expect(rosAnnotation.polarity).toBe('negated');
    const scheduledSpan = doc.spans.find((span) => span.rawExcerpt.includes('검사희망일'))!;
    expect(doc.annotations.find((a) => a.spanId === scheduledSpan.spanId)?.temporality).toBe('scheduled_future');
    expect(splitEmrIntoChunks(raw).map((chunk) => chunk.text).join('')).toBe(raw);
  });

  test('Folded → Re-pull → Promote → Fold is reversible and V1 asks about context without blocking cited rows', async () => {
    const raw = buildLongSyntheticEmr();
    const doc = excludeMarkers(indexEmrLocal(raw, 'case_repull', { primaryDept: '심장내과', referenceDate: '2026-12-16' }));
    saveEmrIndexLocal(doc);
    const folds = searchEmrSpansLocal('case_repull', 'FOLDED_ROS_MARKER', 'folded', 5);
    expect(folds.length).toBeGreaterThan(0);
    const repull = await repullEmrSpans({ caseId: 'case_repull', query: 'FOLDED_ROS_MARKER', rawText: raw, doc, limit: 5 });
    expect(repull.hits.length).toBeGreaterThan(0);
    expect(repull.includedFoldedCount).toBeGreaterThan(0);
    expect(repull.contextBlock).toContain('[S');
    expect(repull.contextBlock).toContain('FOLDED_ROS_MARKER');
    const hit = repull.hits.find((item) => item.span.rawExcerpt.includes('FOLDED_ROS_MARKER'))!;
    expect(hit.pool).toBe('folded');
    const promoted = await promoteRepulledSpan('case_repull', hit, 'repull');
    expect(promoted?.curation.find((c) => c.spanId === hit.span.spanId)?.pool).toBe('active');
    await updateEmrSpanPoolSafe('case_repull', hit.span.sourceId, hit.span.spanId, 'folded', 'USER_FOLD', '사용자 접기', 'user');
    const foldedAgain = await loadEmrIndexSafe('case_repull');
    expect(foldedAgain?.curation.find((c) => c.spanId === hit.span.spanId)?.pool).toBe('folded');

    const rosSpan = doc.spans.find((span) => span.rawExcerpt.includes('FOLDED_ROS_MARKER'))!;
    const marSpan = doc.spans.find((span) => span.rawExcerpt.includes('MAR 08:00') && span.rawExcerpt.includes('X'))!;
    const scheduledSpan = doc.spans.find((span) => span.rawExcerpt.includes('검사희망일'))!;
    const v1 = verifySpanConTextGuard({
      adrRows: [{ term: '발진', evidenceSpans: [{ spanId: rosSpan.spanId, quote: rosSpan.rawExcerpt.slice(0, 10) }] }],
      suspectRows: [{ drug: '합성약 A', evidenceSpans: [{ spanId: marSpan.spanId }, { spanId: 'S9999' }] }],
      concomRows: [{ drug: '합성약 B', evidenceSpans: [{ spanId: scheduledSpan.spanId }] }],
      spans: doc.spans,
      annotations: doc.annotations,
    });
    expect(v1.ok).toBe(true);
    expect(v1.violations).toHaveLength(1);
    expect(v1.violations[0].message).toContain('투약 여부: 합성약 A, 합성약 B.');
    const missing = verifySpanConTextGuard({ suspectRows: [{ drug: '합성약 A', evidenceSpans: [{ spanId: 'S9999' }] }], spans: doc.spans, annotations: doc.annotations });
    expect(missing.violations[0]).toMatchObject({ severity: 'error', spanId: 'S9999' });
  });

  test('emrExtract preserves Assessment(A]), non-date Plan lines, abnormal BP, prefix-distinct findings, and filters scheduled orders', () => {
    const raw = `외래경과     작성과: 심장내과  (2026-11-27)

소견
Chest pain: stable
Left arm Blood pressure
  1) 132/80 bpm
  2) 128/77 bpm

Assessment & Plan
P]
- 2026-11-27 try baseline

외래경과     작성과: 심장내과  (2026-12-01)

소견
Chest pain: exertional
Left arm Blood pressure
  1) 80/35 bpm
  2) 120/80 bpm
Right arm Blood pressure
  1) 118/74 bpm

Assessment(A])
1. 합성 진단
2. 합성 동반질환

P]
- 2026-12-01 합성약 A 10mg 시작
- 비날짜 계획: 추적 관찰

정규 오더 >
  (1) 합성약 A 10mg tab
  (2) 예약 검사 [검사희망일 : 2027-01-25]
`;
    const result = buildEmrExtract(raw);
    expect(result.text).toContain('Chest pain: exertional');
    expect(result.text).toContain('Chest pain: stable');
    expect(result.text).toContain('Assessment(A])');
    expect(result.text).toContain('1. 합성 진단');
    expect(result.text).toContain('비날짜 계획: 추적 관찰');
    expect(result.text).toContain('80/35');
    expect(result.text).not.toContain('118/74');
    expect(result.text).not.toContain('132/80');
    expect(result.text).not.toContain('검사희망일');
    expect(result.orderCount).toBe(1);
  });

  test('decomposed pipeline maps chunks, runs Step A→V1~V3→1x repair→Step B→Step C→V4~V6 for 100K+ EMR', async () => {
    const raw = buildLongSyntheticEmr();
    const doc = excludeMarkers(indexEmrLocal(raw, 'case_pipeline', { primaryDept: '심장내과', referenceDate: '2026-12-16' }));
    const safeSpan = doc.spans.find((span) => {
      const ann = doc.annotations.find((a) => a.spanId === span.spanId);
      const pool = doc.curation.find((c) => c.spanId === span.spanId)?.pool;
      return pool === 'active' && ann && !['ordered_only', 'held', 'not_administered', 'scheduled_future'].includes(ann.adminStatus)
        && ann.temporality !== 'scheduled_future';
    })!;
    const quote = safeSpan.rawExcerpt.trim().slice(0, 12);
    const doseSpan = doc.spans.find((span) => span.rawExcerpt.includes('합성약 A 10mg')) ?? safeSpan;
    const doseQuote = doseSpan.rawExcerpt.trim().slice(0, 12);
    const validRows = {
      adrRows: [{ term: '발진', startDate: '', endDate: '', outcome: '', sae: '비중대', action: '', evidenceSpans: [{ spanId: safeSpan.spanId, quote }] }],
      suspectRows: [{ drug: '합성약 A 10mg', dose: '1', doseNote: '10mg', freq: '1', interval: '1', startDate: '', endDate: '', indication: '', action: '투여중지', rechallenge: '모름', evidenceSpans: [{ spanId: doseSpan.spanId, quote: doseQuote }] }],
      concomRows: [],
      clinicalReasoning: { onset: '원문 스팬 기준', limitations: '발현일 미상' },
      questions: [],
    };
    const prompts: Array<{ stage: string; prompt: string }> = [];
    let extractCalls = 0;
    const output = await runLongEmrPipeline({
      rawEmr: raw,
      caseId: 'case_pipeline',
      reportConfig: DEFAULT_REPORT_CONFIG,
      doc,
      repullQueries: ['FOLDED_ROS_MARKER', '합성 진단'],
      callAi: async (prompt, meta) => {
        prompts.push({ stage: meta.stage, prompt });
        if (meta.stage === 'map') return JSON.stringify({ summary: '합성 청크 요약', suspectedSignals: ['예정 오더'] });
        if (meta.stage === 'extract') {
          extractCalls += 1;
          return JSON.stringify({
            ...validRows,
            adrRows: [{ ...validRows.adrRows[0], evidenceSpans: [{ spanId: 'S9999', quote: '없는 인용' }] }],
          });
        }
        if (meta.stage === 'repair') return JSON.stringify(validRows);
        return JSON.stringify({ opinion: '원문 스팬과 공식 기준에 따라 Possible로 판단합니다.' });
      },
    });
    expect(output.mode).toBe('decomposed');
    expect(output.mapCalls).toBe(splitEmrIntoChunks(raw).length);
    expect(extractCalls).toBe(1);
    expect(output.repairCalls).toBe(1);
    expect(output.opinionCalls).toBe(1);
    expect(output.llmCalls).toBe(output.mapCalls + 3);
    expect(output.verification).toHaveLength(6);
    expect(output.ok).toBe(true);
    expect(output.compiledRules.priority).toEqual([
      'tier1_safety', 'tier1_guideline', 'case', 'profile', 'writing_settings', 'global', 'fallback',
    ]);
    // 평가자가 제외한 문단은 리뷰가 직접 찾아도 돌아오지 않는다.
    expect(output.repullContext).not.toMatch(/FOLDED_|접힘/);
    const stepA = prompts.find((item) => item.stage === 'extract')!;
    expect(stepA.prompt).not.toContain('FOLDED_OTHER_MARKER');
    expect(stepA.prompt).not.toContain('FOLDED_ROS_MARKER');
    const stepC = prompts.find((item) => item.stage === 'opinion')!;
    expect(stepC.prompt).not.toContain('FOLDED_OTHER_MARKER');
    expect(stepC.prompt).toContain('온디맨드 원문 재조회');
    expect(stepC.prompt).toContain('[규칙 적용 우선순위]');
  });

  test('8K or less takes fast path without chunk Map calls', async () => {
    const raw = '합성약 A 10mg 투여 후 발진이 발생하였다. 중단 후 호전되었다.';
    expect(choosePipelineMode(raw)).toBe('fast');
    const doc = indexEmrLocal(raw, 'case_fast', { referenceDate: '2026-12-16' });
    const safeSpan = doc.spans[0];
    const quote = safeSpan.rawExcerpt.trim().slice(0, 8);
    const rows = {
      adrRows: [{ term: '발진', startDate: '', endDate: '', outcome: '회복됨', sae: '비중대', action: '', evidenceSpans: [{ spanId: safeSpan.spanId, quote }] }],
      suspectRows: [{ drug: '합성약 A', dose: '1', doseNote: '10mg', freq: '1', interval: '1', startDate: '', endDate: '', indication: '', action: '투여중지', rechallenge: '모름', evidenceSpans: [{ spanId: safeSpan.spanId, quote }] }],
      concomRows: [], clinicalReasoning: {}, questions: [],
    };
    const output = await runLongEmrPipeline({
      rawEmr: raw,
      caseId: 'case_fast',
      reportConfig: DEFAULT_REPORT_CONFIG,
      doc,
      callAi: async (_prompt, meta) => {
        if (meta.stage === 'extract') return JSON.stringify(rows);
        return JSON.stringify({ opinion: '합성 검토의견' });
      },
    });
    expect(output.mode).toBe('fast');
    expect(output.mapCalls).toBe(0);
    expect(output.extractCalls).toBe(1);
    expect(output.repairCalls).toBe(0);
    expect(output.opinionCalls).toBe(1);
    expect(output.llmCalls).toBe(2);
  });
});
