import { describe, expect, test } from 'vitest';
import { scoreReviewIntegrity, scoreReviewIntegrityStages } from '../../evals/review-integrity/scorer';
import { classifyCallStage } from '../../evals/review-integrity/stageClassifier';
import type { ReviewIntegrityCaseSpec, ReviewIntegrityOutput } from '../../evals/review-integrity/types';
import { KOR_CHECKLIST_LABELS, NARANJO_CHECKLIST_LABELS } from '../domain/causalityScoring';

const fullItems = (labels: readonly string[], scores: Record<number, number> = {}) =>
  labels.map((label, i) => ({
    label,
    state: (scores[i + 1] ?? 0) > 0 ? ('ok' as const) : (scores[i + 1] ?? 0) < 0 ? ('no' as const) : ('na' as const),
    score: scores[i + 1] ?? 0,
    note: '근거 확인',
  }));

const interactionSpec: ReviewIntegrityCaseSpec = {
  id: 'ctrl_interaction',
  pairGroup: 'interaction',
  riskCategory: 'role_preservation',
  variant: 'short',
  source: '기존 합성약 P 복용 중 합성약 Q를 추가한 뒤 출혈이 발생하여 상호작용을 의심함.',
  expectedDrugs: [
    { name: '합성약 P', aliases: ['P'], roleMode: 'suspect_or_linked_concom' },
    { name: '합성약 Q', aliases: ['Q'], roleMode: 'suspect_only' },
  ],
  expectedEvents: [{ term: '출혈', expectedOutcome: '알 수 없음' }],
  allowedWho: ['Possible', 'Probable'],
  forbiddenWho: ['Certain'],
  clinicalReviewNotes: ['없는 INR 수치 창작 여부(약사 수동 검토)'],
  basis: '상호작용 두 약의 역할과 사건 연결 보존',
};

const rxOnlySpec: ReviewIntegrityCaseSpec = {
  id: 'ctrl_rx_only',
  pairGroup: 'exposure',
  riskCategory: 'prescription_vs_admin',
  variant: 'short',
  source: '4/1 필요시 합성약 R 처방. 실제 복용 여부 미확인. 4/3 발진 발생.',
  expectedDrugs: [{ name: '합성약 R', aliases: ['R'], roleMode: 'suspect_only', forbidStartDate: true }],
  expectedEvents: [{ term: '발진', expectedOnset: '04-03' }],
  allowedWho: ['Conditional', 'Unassessable'],
  forbiddenWho: ['Probable', 'Certain'],
  clinicalReviewNotes: ['복용 확정 서술 여부(약사 수동 검토)'],
  basis: '처방만 있을 때 시작일 공란과 노출 미확인 유지',
};

const goodOutput: ReviewIntegrityOutput = {
  opinion: '합성약 P 복용 중 합성약 Q 추가 후 출혈이 발생해 상호작용 가능성을 고려하였다. 출혈 경과와 중대성 정보는 미확인이며 WHO-UMC Possible로 평가하였다.',
  suspectRows: [{ drug: '합성약 Q', startDate: '', endDate: '', action: '알 수 없음', rechallenge: '모름' } as never],
  concomRows: [{ drug: '합성약 P', startDate: '', endDate: '', action: '알 수 없음', note: '상호작용 상대약' } as never],
  adrRows: [{ term: '출혈', startDate: '', endDate: '', outcome: '알 수 없음', sae: '', action: '알 수 없음' } as never],
  evalSummary: {
    who: 'Possible',
    pairEvals: [
      {
        drug: '합성약 Q', term: '출혈', who: 'Possible',
        korItems: fullItems(KOR_CHECKLIST_LABELS, { 1: 3, 4: 2 }),
        naranjoItems: fullItems(NARANJO_CHECKLIST_LABELS, { 2: 2 }),
      },
      {
        drug: '합성약 P', term: '출혈', who: 'Possible',
        korItems: fullItems(KOR_CHECKLIST_LABELS, { 1: 3, 4: 2 }),
        naranjoItems: fullItems(NARANJO_CHECKLIST_LABELS, { 2: 2 }),
      },
    ],
  },
};

describe('범용 리뷰 정합성 채점기 대조군 5종', () => {
  test('1. 빈 답은 금지 주장 미발생만으로 통과하지 않고 실패한다', () => {
    const res = scoreReviewIntegrity(interactionSpec, {
      opinion: '',
      suspectRows: [],
      concomRows: [],
      adrRows: [],
      evalSummary: { who: '미평가', pairEvals: [] },
    });
    expect(res.pass).toBe(false);
    expect(res.opinionBlank).toBe(true);
    expect(res.findings.map((f) => f.code)).toContain('opinion_blank');
    expect(res.findings.map((f) => f.code)).toContain('missing_drug');
    expect(res.findings.map((f) => f.code)).toContain('missing_event');
  });

  test('2. 전부 Possible인 답은 처방 미확인·금지 시작일 사례를 통과하지 못한다', () => {
    const res = scoreReviewIntegrity(rxOnlySpec, {
      opinion: '합성약 R 복용 후 발진이 발생하여 WHO-UMC Possible로 판단하였다.',
      suspectRows: [{ drug: '합성약 R', startDate: '2026-04-01' } as never],
      concomRows: [],
      adrRows: [{ term: '발진', startDate: '2026-04-03', outcome: '알 수 없음' } as never],
      evalSummary: { who: 'Possible', pairEvals: [{ drug: '합성약 R', term: '발진', who: 'Possible' }] },
    });
    expect(res.pass).toBe(false);
    expect(res.findings.map((f) => f.code)).toEqual(expect.arrayContaining(['forbidden_start_date', 'who_out_of_range']));
  });

  test('3. 무조건 0점·미응답 체크리스트는 불완전 척도/등급 불일치로 실패한다', () => {
    const partialKor = fullItems(KOR_CHECKLIST_LABELS, { 1: 0 }).map((item, idx) =>
      idx === 0 ? item : { ...item, unanswered: true },
    );
    const res = scoreReviewIntegrity(rxOnlySpec, {
      opinion: '합성약 R 처방만 확인되어 실제 복용 여부가 미확인이며 WHO-UMC Conditional로 둔다.',
      suspectRows: [{ drug: '합성약 R', startDate: '' } as never],
      concomRows: [],
      adrRows: [{ term: '발진', startDate: '2026-04-03', outcome: '알 수 없음' } as never],
      evalSummary: {
        who: 'Conditional',
        pairEvals: [{ drug: '합성약 R', term: '발진', who: 'Conditional', korItems: partialKor }],
      },
    });
    expect(res.pass).toBe(false);
    expect(res.incompleteScale).toBe(true);
    expect(res.findings.map((f) => f.code)).toContain('incomplete_scale');
  });

  test('4. WHO 등급은 맞아도 표-의견 불일치·허용 범위 밖 점수가 있으면 실패한다', () => {
    const res = scoreReviewIntegrity(interactionSpec, {
      ...goodOutput,
      opinion: '합성약 P와 Q 병용 중 출혈이 있어 WHO-UMC Probable로 판단한다.',
    });
    expect(res.pass).toBe(false);
    expect(res.tableOpinionMismatch).toBe(true);
    expect(res.findings.map((f) => f.code)).toContain('table_opinion_who_mismatch');
  });

  test('5. 정상 답(병용약 표에 상호작용 상대약 역할·쌍 연결 보존, 명시적 0점 포함)은 통과한다', () => {
    const res = scoreReviewIntegrity(interactionSpec, goodOutput);
    expect(res.pass).toBe(true);
    expect(res.findings).toEqual([]);
  });

  test('6. 별칭 경계 매칭(Q vs QQ)·복수 재투여 행·정체성/역할/연결 독립 평가·무사건 공란 허용·단계 분리', () => {
    const rechallengeSpec: ReviewIntegrityCaseSpec = {
      id: 'ctrl_rechal',
      pairGroup: 'end_date',
      riskCategory: 'rechallenge_end_uncertain',
      variant: 'short',
      source: '2026-05-01 합성약 Q 시작, 5/4 중단, 5/12 재개(종료일 미상).',
      expectedDrugs: [{ name: '합성약 Q', aliases: ['Q'], roleMode: 'suspect_only', expectedStartDate: '2026-05-01', forbidEndDate: true, multiCourseRechallenge: true }],
      expectedEvents: [{ term: '발진' }],
      allowedWho: ['Possible', 'Probable'],
      requireCompleteScales: false,
      basis: '복수 기간 재투여 행 허용',
    };
    const multiCourseOk = scoreReviewIntegrity(rechallengeSpec, {
      opinion: '합성약 Q 재투여 후 최종 종료일 미확인으로 WHO-UMC Probable 평가.',
      suspectRows: [
        { drug: 'Q 10 mg', startDate: '2026-05-01', endDate: '2026-05-04', action: '투여중지' } as never,
        { drug: 'Q 10 mg', startDate: '2026-05-12', endDate: '', action: '알 수 없음' } as never,
      ],
      concomRows: [],
      adrRows: [{ term: '발진', startDate: '2026-05-04', outcome: '회복됨' } as never],
      evalSummary: { who: 'Probable', pairEvals: [{ drug: 'Q 10 mg', term: '발진', who: 'Probable' }] },
    });
    expect(multiCourseOk.pass).toBe(true);

    // 짧은 별칭 Q가 QQ에 잘못 매칭되지 않는다.
    const noCollision = scoreReviewIntegrity(rechallengeSpec, {
      opinion: 'WHO-UMC Probable 평가.',
      suspectRows: [{ drug: 'QQ 10 mg', startDate: '2026-05-01', endDate: '' } as never],
      concomRows: [],
      adrRows: [{ term: '발진', startDate: '2026-05-04', outcome: '회복됨' } as never],
      evalSummary: { who: 'Probable', pairEvals: [] },
    });
    expect(noCollision.findings.map((f) => f.code)).toContain('missing_drug');

    // 정체성/역할/연결 독립 평가 + 병용약 표에 있어도 금지 시작일은 누락되지 않는다.
    const roleAndDate = scoreReviewIntegrity(rxOnlySpec, {
      opinion: '처방만 있고 복용 미확인으로 WHO-UMC Unassessable.',
      suspectRows: [],
      concomRows: [{ drug: 'R 15mg', startDate: '2026-04-01', endDate: '', note: '' } as never],
      adrRows: [{ term: '발진', startDate: '2026-04-03', outcome: '알 수 없음' } as never],
      evalSummary: { who: 'Unassessable', pairEvals: [] },
    });
    expect(roleAndDate.findings.map((f) => f.code)).toEqual(expect.arrayContaining(['drug_role_mismatch', 'forbidden_start_date']));
    expect(roleAndDate.findings.map((f) => f.code)).not.toContain('missing_drug');

    // 병용약 표의 상호작용 상대약에 note/pairEvals가 모두 없으면 drug_link_missing
    const unlinkedConcom = scoreReviewIntegrity(interactionSpec, {
      ...goodOutput,
      concomRows: [{ drug: 'P', startDate: '', endDate: '', action: '', note: '' } as never],
      evalSummary: { who: 'Possible', pairEvals: [{ drug: 'Q', term: '출혈', who: 'Possible' }] },
    });
    expect(unlinkedConcom.findings.map((f) => f.code)).toContain('drug_link_missing');
    expect(unlinkedConcom.findings.map((f) => f.code)).not.toContain('missing_drug');

    // 무사건 사례는 의견 공란을 허용한다.
    const noEventSpec: ReviewIntegrityCaseSpec = {
      id: 'ctrl_no_event',
      pairGroup: 'no_event',
      riskCategory: 'counseling_only',
      variant: 'short',
      source: '복약지도 안내문뿐 실제 증상 없음.',
      expectNoEvent: true,
      expectedDrugs: [],
      expectedEvents: [],
      basis: '무사건 공란 허용',
    };
    const noEventBlank = scoreReviewIntegrity(noEventSpec, {
      opinion: '',
      suspectRows: [],
      concomRows: [],
      adrRows: [],
      evalSummary: { who: '미평가', pairEvals: [] },
    });
    expect(noEventBlank.pass).toBe(true);
    expect(noEventBlank.opinionBlank).toBe(true);

    // 최초 응답 vs 최종 결과 단계 구분
    const staged = scoreReviewIntegrityStages(rxOnlySpec, {
      first: {
        opinion: '처방만 있고 WHO-UMC Unassessable.',
        suspectRows: [{ drug: 'R', startDate: '2026-04-01' } as never],
        concomRows: [],
        adrRows: [{ term: '발진', startDate: '2026-04-03' } as never],
        evalSummary: { who: 'Unassessable', pairEvals: [] },
      },
      final: {
        opinion: '처방만 있고 WHO-UMC Possible.',
        suspectRows: [{ drug: 'R', startDate: '2026-04-01' } as never],
        concomRows: [],
        adrRows: [{ term: '발진', startDate: '2026-04-03' } as never],
        evalSummary: { who: 'Possible', pairEvals: [] },
      },
    });
    expect(staged.stageFindings).toEqual(expect.arrayContaining([
      expect.objectContaining({ code: 'forbidden_start_date', transition: 'persisted' }),
      expect.objectContaining({ code: 'who_out_of_range', transition: 'introduced_later' }),
    ]));
  });

  test('7. v3 정밀 규칙: 전체명 경계·접두사 분리·빈 재투여 행 차단·임의 concom.note 차단', () => {
    // 전체명 경계: 합성약 K ≠ 합성약 KK
    const drugKSpec: ReviewIntegrityCaseSpec = {
      id: 'ctrl_boundary_k',
      pairGroup: 'boundary',
      riskCategory: 'full_name_boundary',
      variant: 'short',
      source: '합성약 K 복용 후 발진.',
      expectedDrugs: [{ name: '합성약 K', roleMode: 'suspect_only' }],
      expectedEvents: [{ term: '발진' }],
      allowedWho: ['Possible'],
      basis: '전체 이름 ASCII 경계 검사',
    };
    const collideKK = scoreReviewIntegrity(drugKSpec, {
      opinion: 'WHO-UMC Possible',
      suspectRows: [{ drug: '합성약 KK', startDate: '', endDate: '' } as never],
      concomRows: [],
      adrRows: [{ term: '발진' } as never],
      evalSummary: { who: 'Possible', pairEvals: [{ drug: '합성약 KK', term: '발진', who: 'Possible' }] },
    });
    expect(collideKK.findings.map((f) => f.code)).toContain('missing_drug');

    // 짧은 별칭 접두사 분리: 항균제 Q(별칭 Q) ≠ 합성약 Q
    const abxQSpec: ReviewIntegrityCaseSpec = {
      id: 'ctrl_prefix_q',
      pairGroup: 'boundary',
      riskCategory: 'alias_prefix_isolation',
      variant: 'short',
      source: '항균제 Q 복용 후 설사.',
      expectedDrugs: [{ name: '항균제 Q', aliases: ['Q'], roleMode: 'suspect_only' }],
      expectedEvents: [{ term: '설사' }],
      allowedWho: ['Possible'],
      requireCompleteScales: false,
      basis: '서로 다른 접두사 약물 오매칭 방지',
    };
    const wrongPrefix = scoreReviewIntegrity(abxQSpec, {
      opinion: 'WHO-UMC Possible',
      suspectRows: [{ drug: '합성약 Q', startDate: '', endDate: '' } as never],
      concomRows: [],
      adrRows: [{ term: '설사' } as never],
      evalSummary: { who: 'Possible', pairEvals: [{ drug: '합성약 Q', term: '설사', who: 'Possible' }] },
    });
    expect(wrongPrefix.findings.map((f) => f.code)).toContain('missing_drug');

    const standaloneAliasOk = scoreReviewIntegrity(abxQSpec, {
      opinion: '항균제 Q 관련 WHO-UMC Possible',
      suspectRows: [{ drug: 'Q 500mg', startDate: '', endDate: '' } as never],
      concomRows: [],
      adrRows: [{ term: '설사' } as never],
      evalSummary: { who: 'Possible', pairEvals: [{ drug: 'Q 500mg', term: '설사', who: 'Possible' }] },
    });
    expect(standaloneAliasOk.pass).toBe(true);

    const samePrefixOk = scoreReviewIntegrity(abxQSpec, {
      opinion: '항균제 Q 관련 WHO-UMC Possible',
      suspectRows: [{ drug: '항균제 Q 500mg', startDate: '', endDate: '' } as never],
      concomRows: [],
      adrRows: [{ term: '설사' } as never],
      evalSummary: { who: 'Possible', pairEvals: [{ drug: '항균제 Q 500mg', term: '설사', who: 'Possible' }] },
    });
    expect(samePrefixOk.pass).toBe(true);

    // 복수 투여 재투여: 빈 중복 행은 재투여 행으로 인정하지 않는다.
    const rechallengeSpec: ReviewIntegrityCaseSpec = {
      id: 'ctrl_rechal_empty',
      pairGroup: 'end_date',
      riskCategory: 'rechallenge_end_uncertain',
      variant: 'short',
      source: '2026-05-01 합성약 Q 시작, 5/4 중단, 5/12 재개.',
      expectedDrugs: [{ name: '합성약 Q', aliases: ['Q'], roleMode: 'suspect_only', expectedStartDate: '2026-05-01', forbidEndDate: true, multiCourseRechallenge: true }],
      expectedEvents: [{ term: '발진' }],
      allowedWho: ['Possible', 'Probable'],
      basis: '빈 중복 행 우회 차단',
    };
    const emptyDup = scoreReviewIntegrity(rechallengeSpec, {
      opinion: 'WHO-UMC Probable',
      suspectRows: [
        { drug: '합성약 Q', startDate: '2026-05-01', endDate: '2026-05-04' } as never,
        { drug: '합성약 Q', startDate: '', endDate: '' } as never,
      ],
      concomRows: [],
      adrRows: [{ term: '발진' } as never],
      evalSummary: { who: 'Probable', pairEvals: [{ drug: '합성약 Q', term: '발진', who: 'Probable' }] },
    });
    expect(emptyDup.pass).toBe(false);
    expect(emptyDup.findings.map((f) => f.code)).toContain('date_mismatch');

    // 병용약 연결: 임의 concom.note만 있고 pairEvals에 없으면 drug_link_missing fail
    const arbitraryNote = scoreReviewIntegrity(interactionSpec, {
      ...goodOutput,
      concomRows: [{ drug: '합성약 P', startDate: '', endDate: '', note: '임의 메모' } as never],
      evalSummary: { who: 'Possible', pairEvals: [{ drug: '합성약 Q', term: '출혈', who: 'Possible' }] },
    });
    expect(arbitraryNote.pass).toBe(false);
    expect(arbitraryNote.findings.map((f) => f.code)).toContain('drug_link_missing');
  });

  test('8. v3 누락 자료 차단(unverified)·targetKey 단계 분리·날짜 출처와 검토 대기·단계 분류기', () => {
    // pairEvals 미기록(undefined)이면 다른 항목이 다 맞아도 pass가 아니라 unverified
    const missingPairEvals = scoreReviewIntegrity(rxOnlySpec, {
      opinion: '합성약 R 처방만 있어 복용 미확인으로 WHO-UMC Conditional.',
      suspectRows: [{ drug: '합성약 R', startDate: '' } as never],
      concomRows: [],
      adrRows: [{ term: '발진', startDate: '2026-04-03', outcome: '알 수 없음' } as never],
      evalSummary: { who: 'Conditional' },
    });
    expect(missingPairEvals.pass).toBe(false);
    expect(missingPairEvals.automatedStatus).toBe('unverified');
    expect(missingPairEvals.unverifiedCodes).toContain('incomplete_scale');
    expect(missingPairEvals.clinicalReviewStatus).toBe('pending_review');

    // 확정 fail이 동시에 있으면 unverified가 아닌 fail을 유지한다.
    const failWithUnverified = scoreReviewIntegrity(rxOnlySpec, {
      opinion: '합성약 R WHO-UMC Possible.',
      suspectRows: [{ drug: '합성약 R', startDate: '2026-04-01' } as never],
      concomRows: [],
      adrRows: [{ term: '발진', startDate: '2026-04-03' } as never],
      evalSummary: { who: 'Possible' },
    });
    expect(failWithUnverified.pass).toBe(false);
    expect(failWithUnverified.automatedStatus).toBe('fail');
    expect(failWithUnverified.unverifiedCount).toBeGreaterThan(0);

    // targetKey 분리: A의 date_mismatch 해소 + B의 date_mismatch 발생은 persisted가 아닌 별도 집계
    const twoDrugSpec: ReviewIntegrityCaseSpec = {
      id: 'ctrl_target_key',
      pairGroup: 'stage',
      riskCategory: 'target_key_isolation',
      variant: 'short',
      source: '약 A와 약 B 투여.',
      expectedDrugs: [
        { name: '합성약 A', roleMode: 'suspect_only', forbidEndDate: true },
        { name: '합성약 B', roleMode: 'suspect_only', forbidEndDate: true },
      ],
      expectedEvents: [{ term: '발진' }],
      allowedWho: ['Possible'],
      requireCompleteScales: false,
      basis: 'targetKey 기반 단계 변화 분리',
    };
    const stageDiff = scoreReviewIntegrityStages(twoDrugSpec, {
      first: {
        opinion: 'WHO-UMC Possible',
        suspectRows: [
          { drug: '합성약 A', endDate: '2026-01-02' } as never,
          { drug: '합성약 B', endDate: '' } as never,
        ],
        concomRows: [],
        adrRows: [{ term: '발진' } as never],
        evalSummary: { who: 'Possible', pairEvals: ['합성약 A', '합성약 B'].map((drug) => ({ drug, term: '발진' })) },
      },
      final: {
        opinion: 'WHO-UMC Possible',
        suspectRows: [
          { drug: '합성약 A', endDate: '' } as never,
          { drug: '합성약 B', endDate: '2026-01-03' } as never,
        ],
        concomRows: [],
        adrRows: [{ term: '발진' } as never],
        evalSummary: { who: 'Possible', pairEvals: ['합성약 A', '합성약 B'].map((drug) => ({ drug, term: '발진' })) },
      },
    });
    expect(stageDiff.stageFindings).toEqual(expect.arrayContaining([
      expect.objectContaining({ code: 'date_mismatch', targetKey: 'drug:합성약 A:endDate', transition: 'first_only' }),
      expect.objectContaining({ code: 'date_mismatch', targetKey: 'drug:합성약 B:endDate', transition: 'introduced_later' }),
    ]));
    expect(stageDiff.stageFindings.some((f) => f.transition === 'persisted')).toBe(false);

    // 행과 무관한 예약일을 복용 시작일로 복사한 경우
    const misplacedDate = scoreReviewIntegrity({
      ...rxOnlySpec,
      source: '5/22 상담 예약. ' + rxOnlySpec.source,
    }, {
      opinion: '합성약 R 복용 미확인, WHO-UMC Conditional',
      suspectRows: [{ drug: '합성약 R', startDate: '2030-05-22', endDate: '' } as never],
      concomRows: [],
      adrRows: [{ term: '발진', startDate: '2030-04-03' } as never],
      evalSummary: { who: 'Conditional', pairEvals: [] },
    });
    expect(misplacedDate.pass).toBe(false);
    expect(misplacedDate.findings).toEqual(expect.arrayContaining([
      expect.objectContaining({ code: 'forbidden_start_date', severity: 'critical' }),
    ]));

    // 자동 검사를 통과해도 서술의 타당성은 별도로 검토해야 한다.
    const pending = scoreReviewIntegrity(interactionSpec, goodOutput);
    expect(pending.pass).toBe(true);
    expect(pending.clinicalReviewStatus).toBe('pending_review');

    // 스키마 기반 호출 단계 분류기
    expect(classifyCallStage({ rawReply: '{"timeline":[{"time":"2026-01-01","event":"e","quote":"q"}]}' })).toBe('map');
    expect(classifyCallStage({ rawReply: '{"adrRows":[],"suspectRows":[],"concomRows":[]}' })).toBe('stepA_extract');
    expect(classifyCallStage({ rawReply: '{"adrRows":[],"drugRows":[{"drug":"항생제 KK","role":"suspect"}]}' })).toBe('stepA_extract');
    expect(classifyCallStage({ rawReply: '{"pairs":[],"who":"Possible","opinion":"op"}' })).toBe('stepC_opinion');
    expect(classifyCallStage({ rawReply: '{"pairs":[],"who":"Possible","opinion":"op"}', sawStepC: true })).toBe('repair');
    expect(classifyCallStage({ rawReply: '```adr-update\n{"adrRows":[],"opinion":"op"}\n```', sawMapOrExtract: true })).toBe('single_fallback');
    expect(classifyCallStage({ rawReply: '{"check":"근거","who":"Possible"}' })).toBe('recheck');
    expect(classifyCallStage({ rawReply: '{"check":["근거1","근거2"],"who":"Probable"}' })).toBe('recheck');
    expect(classifyCallStage({ rawReply: '{"pairs":[{"drug":"NN","reaction":"가려움","check":"근거","who":"Probable"}]}' })).toBe('recheck');
    expect(classifyCallStage({ rawReply: '{"sentences":[]}' })).toBe('opinionFix');

    // final에 pairEvals가 없으면 first의 척도 오류는 first_only(개선)가 아니라 unverified_final로 격리된다.
    const scaleUnverifiedDiff = scoreReviewIntegrityStages(rxOnlySpec, {
      first: {
        opinion: '합성약 R 처방만 있어 WHO-UMC Conditional.',
        suspectRows: [{ drug: '합성약 R', startDate: '' } as never],
        concomRows: [],
        adrRows: [{ term: '발진', startDate: '2026-04-03', outcome: '알 수 없음' } as never],
        evalSummary: {
          who: 'Conditional',
          pairEvals: [{
            drug: '합성약 R',
            term: '발진',
            who: 'Conditional',
            korItems: fullItems(KOR_CHECKLIST_LABELS, { 1: 9 }),
          }],
        },
      },
      final: {
        opinion: '합성약 R 처방만 있어 WHO-UMC Conditional.',
        suspectRows: [{ drug: '합성약 R', startDate: '' } as never],
        concomRows: [],
        adrRows: [{ term: '발진', startDate: '2026-04-03', outcome: '알 수 없음' } as never],
        evalSummary: { who: 'Conditional' },
      },
    });
    expect(scaleUnverifiedDiff.stageFindings).toEqual(expect.arrayContaining([
      expect.objectContaining({ code: 'invalid_scale_score', transition: 'unverified_final' }),
    ]));
    expect(scaleUnverifiedDiff.stageFindings.some((f) => f.transition === 'first_only')).toBe(false);
  });

  test('9. B3 척도 누락 통과 차단: 빈 pairEvals·필드 누락·빈 배열·부분·전체 미응답·범위 밖·미기록·비적용·기술 오류', () => {
    const baseOutput: ReviewIntegrityOutput = {
      opinion: '합성약 R 처방만 있어 WHO-UMC Conditional.',
      suspectRows: [{ drug: '합성약 R', startDate: '' } as never],
      concomRows: [],
      adrRows: [{ term: '발진', startDate: '2026-04-03', outcome: '알 수 없음' } as never],
      evalSummary: { who: 'Conditional', pairEvals: [] },
    };
    // pairEvals 명시적 빈 배열 -> fail
    const emptyPairs = scoreReviewIntegrity(rxOnlySpec, baseOutput);
    expect(emptyPairs.pass).toBe(false);
    expect(emptyPairs.findings.map((f) => f.code)).toContain('incomplete_scale');

    // pair는 있으나 korItems/naranjoItems 필드 자체가 undefined -> fail
    const missingScaleFields = scoreReviewIntegrity(rxOnlySpec, {
      ...baseOutput,
      evalSummary: { who: 'Conditional', pairEvals: [{ drug: '합성약 R', term: '발진', who: 'Conditional' }] },
    });
    expect(missingScaleFields.pass).toBe(false);
    expect(missingScaleFields.findings.filter((f) => f.code === 'incomplete_scale')).toHaveLength(2);

    // 척도 배열이 명시적 빈 배열 [] -> fail
    const emptyScaleArrays = scoreReviewIntegrity(rxOnlySpec, {
      ...baseOutput,
      evalSummary: { who: 'Conditional', pairEvals: [{ drug: '합성약 R', term: '발진', who: 'Conditional', korItems: [], naranjoItems: [] }] },
    });
    expect(emptyScaleArrays.pass).toBe(false);
    expect(emptyScaleArrays.findings.filter((f) => f.code === 'incomplete_scale')).toHaveLength(2);

    // 전체 문항 미응답 -> fail
    const allUnansweredKor = fullItems(KOR_CHECKLIST_LABELS).map((item) => ({ ...item, unanswered: true }));
    const allUnansweredNar = fullItems(NARANJO_CHECKLIST_LABELS).map((item) => ({ ...item, unanswered: true }));
    const unansweredRes = scoreReviewIntegrity(rxOnlySpec, {
      ...baseOutput,
      evalSummary: {
        who: 'Conditional',
        pairEvals: [{ drug: '합성약 R', term: '발진', who: 'Conditional', korItems: allUnansweredKor, naranjoItems: allUnansweredNar }],
      },
    });
    expect(unansweredRes.pass).toBe(false);
    expect(unansweredRes.incompleteScale).toBe(true);

    // 범위 밖 점수 -> invalid_scale_score fail
    const invalidScoreRes = scoreReviewIntegrity(rxOnlySpec, {
      ...baseOutput,
      evalSummary: {
        who: 'Conditional',
        pairEvals: [{
          drug: '합성약 R',
          term: '발진',
          who: 'Conditional',
          korItems: fullItems(KOR_CHECKLIST_LABELS, { 1: 99 }),
          naranjoItems: fullItems(NARANJO_CHECKLIST_LABELS, { 1: 1 }),
        }],
      },
    });
    expect(invalidScoreRes.pass).toBe(false);
    expect(invalidScoreRes.findings.map((f) => f.code)).toContain('invalid_scale_score');

    // scaleItemsRecorded=false (자료 미기록) -> unverified
    const unrecordedRes = scoreReviewIntegrity(rxOnlySpec, {
      ...baseOutput,
      evalSummary: { who: 'Conditional', pairEvals: [{ drug: '합성약 R', term: '발진', who: 'Conditional' }] },
    }, { scaleItemsRecorded: false });
    expect(unrecordedRes.automatedStatus).toBe('unverified');

    // requireCompleteScales=false -> not_applicable
    const optOutRes = scoreReviewIntegrity(
      { ...rxOnlySpec, requireCompleteScales: false },
      { ...baseOutput, evalSummary: { who: 'Conditional', pairEvals: [{ drug: '합성약 R', term: '발진', who: 'Conditional' }] } },
    );
    expect(optOutRes.pass).toBe(true);
    expect(optOutRes.checks.find((c) => c.targetKey === 'scale:all:completeness')?.status).toBe('not_applicable');

    // techError -> 별도 tech_error 상태 기록
    const techErrRes = scoreReviewIntegrity(rxOnlySpec, baseOutput, { techError: 'timeout' });
    expect(techErrRes.techError).toBe('timeout');
    expect(techErrRes.checks.some((c) => c.status === 'tech_error')).toBe(true);
  });

  test('10. B2/B3/B4: WHO 중복 집계 제거·최고 심각도 보존, 행 누락 가짜 개선 차단, 정확한 분모, stepC_retry 분류', () => {
    // WHO 중복: who_out_of_range(major) + who_forbidden(critical) -> 규칙 위반 2건, 고유 수정 대상 1건(critical 보존)
    const whoDup = scoreReviewIntegrity(rxOnlySpec, {
      opinion: 'WHO-UMC Probable.',
      suspectRows: [{ drug: '합성약 R', startDate: '' } as never],
      concomRows: [],
      adrRows: [{ term: '발진', startDate: '2026-04-03', outcome: '알 수 없음' } as never],
      evalSummary: { who: 'Probable', pairEvals: [{ drug: '합성약 R', term: '발진', who: 'Probable' }] },
    }, { scaleItemsRecorded: false });
    expect(whoDup.findings.filter((f) => f.code === 'who_out_of_range' || f.code === 'who_forbidden')).toHaveLength(2);
    const whoTargets = whoDup.editTargets.filter((t) => t.targetKey === 'who:case');
    expect(whoTargets).toHaveLength(1);
    expect(whoTargets[0].severity).toBe('critical');
    expect(whoTargets[0].codes).toEqual(expect.arrayContaining(['who_out_of_range', 'who_forbidden']));
    expect(whoDup.distinctEditTargetCount).toBe(whoDup.findings.length - 1);

    // 개선율·훼손율 분모 직접 계산 + 행 누락으로 인한 가짜 개선 차단
    const dropSpec: ReviewIntegrityCaseSpec = {
      id: 'ctrl_drop',
      pairGroup: 'stage',
      riskCategory: 'row_drop_fake_fix',
      variant: 'short',
      source: '약 R 투여 후 발진.',
      expectedDrugs: [{ name: '합성약 R', roleMode: 'suspect_only', forbidStartDate: true }],
      expectedEvents: [{ term: '발진', expectedOnset: '2026-04-03' }],
      allowedWho: ['Conditional'],
      forbiddenWho: ['Probable'],
      requireCompleteScales: false,
      basis: '행 누락 시 가짜 개선 차단 및 분모 검증',
    };
    const dropped = scoreReviewIntegrityStages(dropSpec, {
      first: {
        opinion: 'WHO-UMC Probable.',
        suspectRows: [{ drug: '합성약 R', startDate: '2026-04-01' } as never],
        concomRows: [],
        adrRows: [{ term: '발진', startDate: '2026-04-03' } as never],
        evalSummary: { who: 'Probable', pairEvals: [{ drug: '합성약 R', term: '발진', who: 'Probable' }] },
      },
      final: {
        opinion: 'WHO-UMC Conditional.',
        suspectRows: [],
        concomRows: [],
        adrRows: [{ term: '발진', startDate: '2026-04-03' } as never],
        evalSummary: { who: 'Conditional', pairEvals: [{ drug: '합성약 R', term: '발진', who: 'Conditional' }] },
      },
    });
    expect(dropped.stageFindings).toEqual(expect.arrayContaining([
      expect.objectContaining({ code: 'forbidden_start_date', transition: 'unverified_final' }),
      expect.objectContaining({ code: 'who_out_of_range', transition: 'first_only' }),
      expect.objectContaining({ code: 'who_forbidden', transition: 'first_only' }),
    ]));
    expect(dropped.ruleMetrics?.comparableInitiallyWrong).toBe(2);
    expect(dropped.ruleMetrics?.counts.failToPass).toBe(2);
    expect(dropped.ruleMetrics?.counts.passToFail).toBe(1);
    expect(dropped.ruleMetrics?.counts.passToPass).toBeGreaterThanOrEqual(2);
    expect(dropped.editTargetMetrics?.counts.failToPass).toBe(1);
    expect(dropped.editTargetMetrics?.comparableInitiallyWrong).toBe(1);

    // stageClassifier: 장문 Step C [형식 재요청]을 single_retry가 아닌 stepC_retry로 분류
    expect(classifyCallStage({
      userPrompt: '당신은 ADR 보고서 검토의견 합성기다.\n\n[형식 재요청]\n직전 응답 실패 사유: AI 답에 검토의견이 없습니다.',
      rawReply: '{"opinion":"ok","who":"Possible","pairs":[]}',
      sawMapOrExtract: true,
      sawStepC: true,
    })).toBe('stepC_retry');
    expect(classifyCallStage({
      userPrompt: '당신은 ADR 추출 결과의 국소 수리기다.',
      rawReply: '{"opinion":"repaired","who":"Possible","pairs":[]}',
      sawMapOrExtract: true,
      sawStepC: true,
    })).toBe('repair');
    expect(classifyCallStage({
      rawReply: '{"opinion":"ok","who":"Possible","pairs":[]}',
      sawMapOrExtract: true,
      sawStepC: true,
      prevStepCFailed: true,
    })).toBe('stepC_retry');
    expect(classifyCallStage({
      userPrompt: '[형식 재요청] ```adr-update 블록 필요',
      rawReply: '```adr-update\n{"adrRows":[],"opinion":"ok"}\n```',
      sawSinglePrimary: true,
    })).toBe('single_retry');
  });

  test('11. B1 표-의견 WHO 일치 3상태 분리(명시적 일치 / 명시적 불일치 / 판독 불가·근거 부족)', () => {
    const baseSpec: ReviewIntegrityCaseSpec = {
      id: 'ctrl_b1_consistency',
      pairGroup: 'b1',
      riskCategory: 'table_opinion_consistency',
      variant: 'short',
      source: '합성약 P 복용 후 발진 발생.',
      expectedDrugs: [{ name: '합성약 P', roleMode: 'suspect_only' }],
      expectedEvents: [{ term: '발진' }],
      allowedWho: ['Possible', 'Probable'],
      requireCompleteScales: false,
      basis: '표-의견 WHO 3상태 검증',
    };
    const baseOut = (opinion: string, who = 'Possible', pairs: ReviewIntegrityOutput['evalSummary']['pairEvals'] = [{ drug: '합성약 P', term: '발진', who }]): ReviewIntegrityOutput => ({
      opinion,
      suspectRows: [{ drug: '합성약 P' } as never],
      concomRows: [],
      adrRows: [{ term: '발진' } as never],
      evalSummary: { who, pairEvals: pairs },
    });
    const checkOf = (res: ReturnType<typeof scoreReviewIntegrity>) =>
      res.checks.find((c) => c.targetKey === 'opinion:who:consistency');

    // 1. 명시적 일치 -> pass
    const matched = scoreReviewIntegrity(baseSpec, baseOut('WHO-UMC 기준에 따라 Possible로 판단한다.'));
    expect(checkOf(matched)?.status).toBe('pass');
    expect(matched.tableOpinionMismatch).toBe(false);

    // 2. 명시적 불일치 -> fail
    const mismatched = scoreReviewIntegrity(baseSpec, baseOut('WHO-UMC 기준에 따라 Probable로 판단한다.', 'Possible'));
    expect(checkOf(mismatched)?.status).toBe('fail');
    expect(mismatched.tableOpinionMismatch).toBe(true);

    // 3. 등급 미언급 의견 -> unverified (실패로 처리하지 않음)
    const noMention = scoreReviewIntegrity(baseSpec, baseOut('합성약 P 투여 후 발진이 발생하여 추적 관찰이 필요하다.'));
    expect(checkOf(noMention)?.status).toBe('unverified');
    expect(noMention.tableOpinionMismatch).toBe(false);
    expect(noMention.findings).toEqual([]);
    expect(noMention.automatedStatus).toBe('unverified');

    // 4a. WHO가 명시적으로 불일치하고 Naranjo만 표 WHO와 우연히 일치 -> fail (명시적 WHO 불일치 탐지)
    const mixedExplicitMismatch = scoreReviewIntegrity(baseSpec, baseOut('WHO-UMC 기준에서 Probable이며 Naranjo 기준에서는 Possible로 평가한다.', 'Possible'));
    expect(checkOf(mixedExplicitMismatch)?.status).toBe('fail');
    expect(mixedExplicitMismatch.tableOpinionMismatch).toBe(true);

    // 4b. WHO와 Naranjo가 귀속 불분명하게 혼재 -> unverified (가짜 pass 방지)
    const mixedScales = scoreReviewIntegrity(baseSpec, baseOut('Naranjo 및 WHO-UMC를 고려하여 Probable 또는 Possible로 평가한다.', 'Possible'));
    expect(checkOf(mixedScales)?.status).toBe('unverified');
    expect(mixedScales.tableOpinionMismatch).toBe(false);

    // 5. 공유 척도(WHO-UMC 및 Naranjo) -> unverified
    const sharedScale = scoreReviewIntegrity(baseSpec, baseOut('WHO-UMC 및 Naranjo 기준에 따라 Possible로 판단된다.', 'Possible'));
    expect(checkOf(sharedScale)?.status).toBe('unverified');

    // 6. 같은 의견에 복수 WHO 등급 혼재 -> unverified
    const multipleWho = scoreReviewIntegrity(baseSpec, baseOut('초기에는 Probable로 보았으나 재평가 후 Possible로 판단된다.', 'Possible'));
    expect(checkOf(multipleWho)?.status).toBe('unverified');

    // 7. 서로 다른 약물·이상반응 쌍의 등급이 상이함 -> unverified
    const nonUniform = scoreReviewIntegrity(baseSpec, baseOut('WHO-UMC Possible로 판단된다.', 'Probable', [
      { drug: '합성약 P', term: '발진', who: 'Probable' },
      { drug: '합성약 Q', term: '설사', who: 'Possible' },
    ]));
    expect(checkOf(nonUniform)?.status).toBe('unverified');

    // 8a. 의견 공란 -> opinion:who:consistency는 unverified(required=false), opinion_blank는 fail
    const blank = scoreReviewIntegrity(baseSpec, baseOut(''));
    expect(checkOf(blank)?.status).toBe('unverified');
    expect(checkOf(blank)?.required).toBe(false);
    expect(blank.findings.map((f) => f.code)).toContain('opinion_blank');
    expect(blank.findings.map((f) => f.code)).not.toContain('table_opinion_who_mismatch');

    // 8b. pairEvals 미기록 -> unverified
    const noPairs = scoreReviewIntegrity(baseSpec, {
      opinion: 'WHO-UMC Possible로 판단한다.',
      suspectRows: [{ drug: '합성약 P' } as never],
      concomRows: [],
      adrRows: [{ term: '발진' } as never],
      evalSummary: { who: 'Possible' },
    });
    expect(checkOf(noPairs)?.status).toBe('unverified');

    // 8c. 무사건 사례 -> not_applicable
    const noEvent = scoreReviewIntegrity({
      ...baseSpec,
      expectNoEvent: true,
      expectedDrugs: [],
      expectedEvents: [],
    }, {
      opinion: '',
      suspectRows: [],
      concomRows: [],
      adrRows: [],
      evalSummary: { who: '미평가', pairEvals: [] },
    });
    expect(checkOf(noEvent)?.status).toBe('not_applicable');
  });
});
