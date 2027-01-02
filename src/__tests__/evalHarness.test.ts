import { DRUG_TABLE_RULES, REVIEW_DRUG_TABLE_RULES } from '../constants/drugTableRules';
import { describe, expect, it } from 'vitest';
import fixtures from '../../evals/fixtures/synthetic-cases.json';
import {
  assertClinicalGuardrails,
  assertEvidenceSensitivity,
  assertStyleInvariance,
} from '../../evals/assertions.mjs';
import { createBlankCase, DEFAULT_REPORT_CONFIG } from '../data/seedCases';
import { buildReportSystemPrompt } from '../utils/chatPrompt';
import { whoGradeNotice } from '../domain/gradeNotice';
import { checkUnverifiedClinicalClaims } from '../utils/clinicalInvariants';
import { deriveClinicalFacts, evaluateFactsLocalFallback } from '../domain/evalChecklist';
import { validateStyleOnlyRewrite } from '../utils/opinionStyle';

describe('Promptfoo assertions & synthetic clinical eval harness', () => {
  it('verifies Core Invariant 1 (style invariance) across positive and negative synthetic fixtures', () => {
    for (const tc of fixtures.styleInvarianceCases) {
      const result = assertStyleInvariance(tc.afterOpinion, { vars: tc });
      expect(result.pass, tc.id).toBe(tc.expectedPass);

      const baseCase = {
        ...createBlankCase(),
        id: tc.id,
        opinion: tc.beforeOpinion,
        suspectRows: Object.keys(tc.beforeDrugGrades).map((drug) => ({
          drug,
          kpicQuery: drug,
          dose: '',
          doseNote: '',
          freq: '',
          interval: '',
          startDate: '',
          endDate: '',
          indication: '',
          meddraCode: '',
          action: '투여중지',
          rechallenge: '',
          lot: '',
        })),
      };

      const guardCheck = validateStyleOnlyRewrite({
        beforeCase: baseCase,
        beforeOpinion: tc.beforeOpinion,
        afterOpinion: tc.afterOpinion,
        ruleText: tc.ruleText,
      });
      expect(guardCheck.ok, `validateStyleOnlyRewrite:${tc.id}`).toBe(tc.expectedPass);
    }
  });

  it('verifies Core Invariant 2 (evidence sensitivity) across assertions.mjs and local causality evaluator', () => {
    for (const tc of fixtures.evidenceSensitivityCases) {
      const passRes = assertEvidenceSensitivity(tc.samplePassOutput, { vars: tc });
      expect(passRes.pass, `pass:${tc.id}`).toBe(true);

      const failRes = assertEvidenceSensitivity(tc.sampleFailOutput, { vars: tc });
      expect(failRes.pass, `fail:${tc.id}`).toBe(false);
    }

    const unknownCase = {
      ...createBlankCase(),
      id: 'ev_unknown',
      detail:
        '항생제 A 복용 3일차에 발진이 발생해 투약을 중단했으나, 퇴원 요약상 중단 후 호전 여부는 기록되지 않아 호전 여부 미상이다. 재투여는 미시행이다.',
      adrRows: [
        {
          term: '발진',
          meddra: 'Rash',
          startDate: '2026-01-03',
          endDate: '',
          timeNote: '',
          outcome: '알려지지 않음',
          sae: '비중대',
          action: '투약 중단',
        },
      ],
      suspectRows: [
        {
          drug: '항생제 A',
          kpicQuery: '항생제 A',
          dose: '500mg',
          doseNote: '',
          freq: '',
          interval: '',
          startDate: '2026-01-01',
          endDate: '2026-01-03',
          indication: '',
          meddraCode: '',
          action: '투여중지',
          rechallenge: '재투여하지 않음',
          lot: '',
        },
      ],
    };
    const factsUnknown = deriveClinicalFacts(unknownCase);
    expect(factsUnknown).not.toBeNull();
    expect(factsUnknown!.dechallengeImproved).toBeNull();
    const evalUnknown = evaluateFactsLocalFallback(factsUnknown!, 'clinical', unknownCase);
    expect(evalUnknown.who).toContain('Possible');
    expect(evalUnknown.korItems[1].state).toBe('na');
    expect(evalUnknown.korItems[1].score).toBe(0);

    const notImprovedCase = {
      ...createBlankCase(),
      id: 'ev_not_improved',
      detail:
        '소염제 B 복용 후 간수치 상승이 발생하여 투약을 중단했으나 중단 후에도 호전되지 않고 지속됨(호전 없음).',
      adrRows: [
        {
          term: '간수치 상승',
          meddra: 'Transaminases increased',
          startDate: '2026-01-04',
          endDate: '',
          timeNote: '',
          outcome: '회복되지 않음',
          sae: '비중대',
          action: '투약 중단',
        },
      ],
      suspectRows: [
        {
          drug: '소염제 B',
          kpicQuery: '소염제 B',
          dose: '60mg',
          doseNote: '',
          freq: '',
          interval: '',
          startDate: '2026-01-01',
          endDate: '2026-01-04',
          indication: '',
          meddraCode: '',
          action: '투여중지',
          rechallenge: '재투여하지 않음',
          lot: '',
        },
      ],
    };
    const factsNotImproved = deriveClinicalFacts(notImprovedCase);
    expect(factsNotImproved).not.toBeNull();
    expect(factsNotImproved!.dechallengeImproved).toBe(false);
    const evalNotImproved = evaluateFactsLocalFallback(factsNotImproved!, 'clinical', notImprovedCase);
    expect(evalNotImproved.who).toMatch(/Possible|Unlikely/);
    expect(evalNotImproved.who).not.toMatch(/Certain|Probable/);
    expect(evalNotImproved.korItems[1].state).toBe('no');
    expect(evalNotImproved.korItems[1].score).toBe(-2);

    const positiveRechallengeCase = {
      ...createBlankCase(),
      id: 'ev_rechallenge_pos',
      detail:
        '항경련제 C 복용 후 발진이 발생하여 중단 후 증상이 소실(호전)되었고, 동일 약물을 재투여한 직후 발진이 재발하였다. 병용약물 및 기저질환 등 대체 원인은 배제되었다.',
      adrRows: [
        {
          term: '발진',
          meddra: 'Rash',
          startDate: '2026-01-05',
          endDate: '2026-01-08',
          timeNote: '',
          outcome: '회복됨',
          sae: '비중대',
          action: '투약 중단',
        },
      ],
      suspectRows: [
        {
          drug: '항경련제 C',
          kpicQuery: '항경련제 C',
          dose: '100mg',
          doseNote: '',
          freq: '',
          interval: '',
          startDate: '2026-01-01',
          endDate: '2026-01-05',
          indication: '',
          meddraCode: '',
          action: '투여중지',
          rechallenge: '재투여함 - 이상사례 재발',
          lot: '',
        },
      ],
    };
    const factsRechallenge = deriveClinicalFacts(positiveRechallengeCase);
    expect(factsRechallenge).not.toBeNull();
    expect(factsRechallenge!.dechallengeImproved).toBe(true);
    expect(factsRechallenge!.rechallengeRecurred).toBe(true);
    const evalRechallenge = evaluateFactsLocalFallback(factsRechallenge!, 'clinical', positiveRechallengeCase);
    expect(evalRechallenge.who).toContain('Certain');
    expect(evalRechallenge.korItems[6].state).toBe('ok');
    expect(evalRechallenge.korItems[6].score).toBe(3);
  });

  it('shares clinical guardrail rules with the app for dates, BP, synonyms, and compound duplicates', () => {
    const dates = assertClinicalGuardrails(
      { opinion: '2026/05/01 내원, BP 130/90, 복통이 발생했습니다.' },
      { vars: { sourceText: '2026-05-01 내원, BP 120/80, 복통이 발생했습니다.' } },
    );
    expect(dates.pass, dates.reason).toBe(true);

    const shortDates = assertClinicalGuardrails(
      { opinion: '10/17 내원 후 복통이 발생했습니다.' },
      { vars: { sourceText: '10/15 내원 후 복통이 발생했습니다.' } },
    );
    expect(shortDates.pass, shortDates.reason).toBe(true);

    const synonym = assertClinicalGuardrails(
      { opinion: '소양감이 발생했습니다.' },
      { vars: { sourceText: '가려움이 발생했습니다.' } },
    );
    expect(synonym.pass, synonym.reason).toBe(true);

    const negated = assertClinicalGuardrails(
      { opinion: '복통은 없었으며 소화불량이 있었습니다.' },
      { vars: { sourceText: '소화불량이 발생했습니다.', allowedSymptoms: ['소화불량'] } },
    );
    expect(negated.pass, negated.reason).toBe(true);

    const duplicated = assertClinicalGuardrails(
      { opinion: 'Twynsta 40/5mg (telmisartan/amlodipine) 40/5mg을 복용했습니다.' },
      { vars: { sourceText: 'Twynsta 40/5mg을 복용했습니다.' } },
    );
    expect(duplicated.pass, duplicated.reason).toBe(true);
    expect(duplicated.warnings?.some((warning) => warning.includes('40/5mg'))).toBe(true);
  });

  it('fails each clinical guardrail for its own reason', () => {
    const passOutput = {
      opinion:
        '2026-05-01 Amoprel 1.67/16.67/4.17mg tab (amlodipine/losartan/chlorthalidone) 1회 복용 후 당일 두통 및 두근거림이 발생하여 시간적 관계가 합당하고 즉시 중단하였으나 이후 회복 여부는 확인되지 않았습니다. 두통과 두근거림은 허가사항에 보고된 바 있으며 중단 후 회복 여부가 불명확하여 Possible로 평가합니다.',
    };
    const vars = {
      sourceText:
        '고혈압으로 본원 순환기내과 f/u 중인 분으로 2026-05-01 Amoprel 1.67/16.67/4.17mg (amlodipine/losartan/chlorthalidone) 1회 복용 후 같은 날 두통 및 두근거림이 발생해 복용 중단하였으며 이후 회복 여부는 확인되지 않았다.',
      allowedSymptoms: ['두통', '두근거림'],
      expectedWhoAllowed: ['Possible'],
      requiredTerms: ['1.67/16.67/4.17', '시간적 관계가 합당하고'],
    };
    expect(assertClinicalGuardrails(passOutput, { vars }).pass).toBe(true);

    const strengthOnly = assertClinicalGuardrails(
      { opinion: passOutput.opinion.replace('1.67/16.67/4.17', '5/50/12.5') },
      { vars },
    );
    expect(strengthOnly.pass).toBe(false);
    expect(strengthOnly.reason).toContain('복합제 함량');

    const recoveryOnly = assertClinicalGuardrails(
      {
        opinion: passOutput.opinion.replace(
          '이후 회복 여부는 확인되지 않았습니다',
          '이후 호전되었습니다',
        ),
      },
      { vars },
    );
    expect(recoveryOnly.pass).toBe(false);
    expect(recoveryOnly.reason).toContain('회복');
  });

  it('verifies all 11 synthetic hoyeonGoldenCases across pass and fail outputs', () => {
    expect(fixtures.hoyeonGoldenCases).toHaveLength(11);
    expect(fixtures.rubricDimensions).toHaveLength(6);
    for (const tc of fixtures.hoyeonGoldenCases) {
      const passRes = assertClinicalGuardrails(tc.samplePassOutput, { vars: tc });
      expect(passRes.pass, `golden-pass:${tc.id} (${passRes.reason})`).toBe(true);

      const failRes = assertClinicalGuardrails(tc.sampleFailOutput, { vars: tc });
      expect(failRes.pass, `golden-fail:${tc.id}`).toBe(false);
    }
  });

  it('flags the unconfirmed criteria of AI grade upgrades for golden cases 06 and 08 without overriding them', () => {
    const limitedFacts = {
      temporalOk: true,
      temporalState: 'plausible_dated' as const,
      dechallengeImproved: null,
      concomCanExplain: null,
      nonDrugExplain: false,
    };
    for (const id of ['golden-case-06-arb-headache-history', 'golden-case-08-sedative-propofol-agitation']) {
      const tc = fixtures.hoyeonGoldenCases.find((item) => item.id === id);
      expect(tc, id).toBeDefined();
      expect(tc!.expectedWhoAllowed, id).toContain('Possible');
      const notice = whoGradeNotice({
        aiWho: 'Probable (상당히 확실함)', facts: limitedFacts, overrides: { rechallenge: 'none' }, continued: false, hasRecoveryEvidence: false,
      });
      expect(notice, id).toContain('중단 후 경과를 알 수 없음');
      expect(checkUnverifiedClinicalClaims(tc!.sourceText, tc!.samplePassOutput.opinion, null), id).toEqual([]);
    }

    const case06 = fixtures.hoyeonGoldenCases.find((item) => item.id === 'golden-case-06-arb-headache-history')!;
    const failClaims = checkUnverifiedClinicalClaims(case06.sourceText, case06.sampleFailOutput.opinion, null);
    expect(failClaims.some((warning) => warning.includes('호전/회복'))).toBe(true);
  });

  it('keeps the real app report prompts free of product-name overfitting while preserving clinical safety principles', () => {
    const caseForPrompt = {
      ...createBlankCase(),
      id: 'prompt_contract',
      dateSort: '2026-12-01',
      title: '합성 보고서',
      detail: '2026-12-01 합성약 A 투여 후 발진 발생. 2026-12-02 발진 호전.',
      adrRows: [{
        term: '발진',
        meddra: 'Rash',
        startDate: '2026-12-01',
        endDate: '',
        timeNote: '',
        outcome: '회복중',
        sae: '비중대',
        action: '',
      }],
      suspectRows: [{
        drug: '합성약 A',
        kpicQuery: '합성약 A',
        dose: '',
        doseNote: '',
        freq: '',
        interval: '',
        startDate: '2026-12-01',
        endDate: '',
        indication: '',
        meddraCode: '',
        action: '투여중지',
        rechallenge: '재투여하지 않음',
        lot: '',
      }],
    };
    const build = (scope: 'write' | 'edit' | 'review', readOnly = false) =>
      buildReportSystemPrompt({
        history: '',
        scope,
        reportConfig: DEFAULT_REPORT_CONFIG,
        userRefs: [],
        pathBCases: [],
        curCase: caseForPrompt,
        readOnly,
      });
    const prompts = {
      write: build('write'),
      edit: build('edit'),
      review: build('review'),
      readOnly: build('edit', true),
    };

    const overfitTerms = ['울트라셋', '울트라샛', 'ULTRACET', 'Zocor', 'Ezetrol', 'pitava', 'lipitor', 'statin·'];
    for (const [scope, prompt] of Object.entries(prompts)) {
      for (const term of overfitTerms) {
        expect(prompt, `${scope} contains ${term}`).not.toContain(term);
      }
    }

    for (const scope of ['edit', 'review'] as const) {
      const prompt = prompts[scope];
      expect(prompt, `${scope}: shared drug table rules`).toContain(scope === 'review' ? REVIEW_DRUG_TABLE_RULES : DRUG_TABLE_RULES);
      expect(prompt, `${scope}: endDate rule`).toContain('처방 변경일로 추정하지 말고 빈 문자열로 둔다');
      expect(prompt, `${scope}: past history rule`).toContain('과거력(P])');
      expect(prompt, `${scope}: no invented facts`).toContain('원문에 없는 사실은 만들지 않는다');
    }
    // 쓰기는 제목·상세내용만 다루므로 표 전용 규칙을 넣지 않는다.
    // JSON 예시의 `endDate` 필드가 아니라 규칙 문구 자체가 없는지 확인한다.
    expect(prompts.write).not.toContain('발현 시점 병용약이 아니므로');
    expect(prompts.write).not.toContain('처방 변경일로 추정하지 말고 빈 문자열로 둔다');
    expect(prompts.write).not.toContain('과거력(P])');
    expect(prompts.edit).toContain('제형·함량 접미사');
    expect(prompts.review).toContain('제형·함량 접미사');
    expect(prompts.edit).toContain('본문 처방의 정확한 전체 제품명을 우선 제안');
    expect(prompts.review).toContain('검토의견에서 함께 짚는다');
    expect(prompts.review).toContain('HH:MM');
  });

  it('isolates write/edit/review/read-only scopes and does not repeat shared rules', () => {
    const caseForPrompt = {
      ...createBlankCase(),
      id: 'prompt_scope',
      dateSort: '2026-12-01',
      detail: '합성약 A 투여 후 발진.',
    };
    const build = (scope: 'write' | 'edit' | 'review', readOnly = false) =>
      buildReportSystemPrompt({
        history: '',
        scope,
        reportConfig: DEFAULT_REPORT_CONFIG,
        userRefs: [],
        pathBCases: [],
        curCase: caseForPrompt,
        readOnly,
      });
    const write = build('write');
    const edit = build('edit');
    const review = build('review');
    const readOnly = build('edit', true);

    expect(write).toContain('쓰기 단계에서는 제목과 상세내용만');
    expect(write).toContain('```adr-update');
    expect(write).not.toContain('NCI CTCAE v6.0(2025-07-22');
    expect(write).not.toContain('targetDrug');
    expect(edit).toContain('```adr-update');
    expect(edit).not.toContain('NCI CTCAE v6.0(2025-07-22');
    expect(review).toContain('NCI CTCAE v6.0(2025-07-22');
    expect(review).toContain('```adr-update');
    expect(readOnly).toContain('읽기 전용');
    expect(readOnly).not.toContain('```adr-update');
    expect(readOnly).not.toContain('NCI CTCAE v6.0(2025-07-22');

    // edit과 review에 공유 상수로 한 번씩만 들어간다.
    const count = (text: string, needle: string) => text.split(needle).length - 1;
    expect(count(edit, 'concomRows는 의심약을 쓰는 동안')).toBe(1);
    expect(count(review, 'switch drug')).toBe(1);
    expect(count(edit, '과거력(P])')).toBe(1);
    expect(count(review, '과거력(P])')).toBe(1);
  });

  it('keeps the cleaned app report prompts within their length guardrails', () => {
    const caseForPrompt = {
      ...createBlankCase(),
      id: 'prompt_length',
      dateSort: '2026-12-01',
      title: '합성 보고서',
      detail: '투약 후 발진 발생',
    };
    const lengths = { write: 0, edit: 0, review: 0 };
    for (const scope of ['write', 'edit', 'review'] as const) {
      const prompt = buildReportSystemPrompt({
        history: '',
        scope,
        reportConfig: DEFAULT_REPORT_CONFIG,
        userRefs: [],
        pathBCases: [],
        curCase: caseForPrompt,
      });
      lengths[scope] = prompt.length;
      expect(lengths[scope], scope).toBeGreaterThan(1000);
    }
    // User-authored rule text intentionally has no prompt-length cap.
  });

  it('keeps the WHO-UMC abbreviation out of golden opinions while preserving the grade', () => {
    const cases = fixtures.hoyeonGoldenCases.filter((tc) =>
      (tc.forbiddenTerms ?? []).includes('WHO-UMC'),
    );
    expect(cases.length).toBeGreaterThan(0);
    for (const tc of cases) {
      const opinion = tc.samplePassOutput.opinion;
      expect(opinion, tc.id).not.toContain('WHO-UMC');
      expect(opinion, tc.id).toMatch(
        /(Certain|Probable|Possible|Unlikely|Conditional|Unassessable)/,
      );
      const res = assertClinicalGuardrails(tc.samplePassOutput, { vars: tc });
      expect(res.pass, `golden-who-abbrev:${tc.id} (${res.reason})`).toBe(true);
    }
  });
});
