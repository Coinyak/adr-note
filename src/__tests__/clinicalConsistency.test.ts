import { representativePair } from '../domain/gradeStatus';
import { describe, expect, test } from 'vitest';
import { createBlankCase, DEFAULT_REPORT_CONFIG } from '../data/seedCases';
import type { AdrCase } from '../types/adr';
import {
  deriveClinicalFacts,
  deriveClinicalFactsForPair,
  evaluateFactsLocalFallback,
  hasExplicitRecoveryEvidence,
  hasNoLocalTreatmentRecord,
  hasObjectiveSevereEvidence,
  reconcileAdrSeverity,
  reconcileOpinionCausality,
  reconcileOpinionSeverity,
} from '../domain/evalChecklist';
import {
  buildPairEvalsForCase,
  normalizePairPart,
  pairKey,
} from '../workspace/pairEvaluation';
import { buildReportSystemPrompt } from '../utils/chatPrompt';

function caseWith(over: Partial<AdrCase>): AdrCase {
  return { ...createBlankCase(), id: 'synthetic_consistency', isBlank: false, ...over };
}

describe('임상 판정 일관성 가드', () => {
  test('본원 기록 없이 환자 진술만 있고 날짜가 없으면 평가 불가로 계산한다', () => {
    const c = caseWith({
      detail:
        '환자가 과거 타병원에서 합성약 A 복용 후 두드러기가 발생했다고 진술하였다. 발생 시기는 확인되지 않았으며 본원 처방 및 투약 기록은 없다.',
      adrRows: [{ term: '두드러기', meddra: '', startDate: '', endDate: '', timeNote: '', outcome: '', sae: '', action: '' }],
      suspectRows: [
        {
          drug: '합성약 A', kpicQuery: '합성약 A', dose: '', doseNote: '', freq: '', interval: '',
          startDate: '', endDate: '', indication: '', meddraCode: '', action: '알 수 없음',
          rechallenge: '모름', lot: '',
        },
      ],
    });
    const facts = deriveClinicalFacts(c);
    expect(facts?.temporalOk).toBeNull();
    expect(facts?.objectiveEvidence).toBe(false);
    expect(deriveClinicalFactsForPair(c, c.adrRows[0], c.suspectRows[0]).objectiveEvidence).toBe(false);
    const localEval = evaluateFactsLocalFallback(facts!, 'clinical', c);
    expect(localEval.who).toBe('Unassessable (평가불가)');
    expect(localEval.temporalState).toBe('missing_unverifiable');
    expect(localEval.dataSufficiency).toBe('insufficient');
    expect(localEval.kor).toBe('0점 (Unlikely)');
    expect(localEval.naranjo).toBe('0점 (Doubtful)');

    // 실제 부정 근거(투여 전 발현 등)는 정보 부족이 아니라 낮은 인과성 점수로 계산한다.
    const negativeEval = evaluateFactsLocalFallback(
      { ...facts!, temporalOk: false, dechallengeImproved: false },
      'clinical',
      c,
    );
    expect(negativeEval.who).toBe('Unlikely (가능성 적음)');
    expect(negativeEval.kor).toMatch(/^-?\d+점 \(Unlikely\)$/);
    expect(negativeEval.naranjo).toMatch(/^-?\d+점 \(Doubtful\)$/);
  });

  test('ANC<500·무과립구증 같은 객관적 근거가 있으면 비중대 행을 중대로 올린다', () => {
    const detail = '합성약 B 복용 중 ANC 318로 감소하여 투약을 중단하고 역격리 및 G-CSF 치료를 시행하였다.';
    expect(hasObjectiveSevereEvidence(detail)).toBe(true);
    expect(hasObjectiveSevereEvidence('이상반응으로 입원 기간이 3일 연장되었다.')).toBe(true);
    const c = caseWith({
      detail,
      adrRows: [{ term: '호중구감소증', meddra: '', startDate: '', endDate: '', timeNote: '', outcome: '회복됨', sae: '비중대', action: '' }],
    });
    expect(reconcileAdrSeverity(c).adrRows[0].sae).toBe('중대 (의학적으로 중요)');
    expect(deriveClinicalFacts(c)?.saeMedicallyImportant).toBe(true);
  });

  test('ANC 실제 수치를 파싱해 500 미만만 중대 근거로 인정한다', () => {
    expect(hasObjectiveSevereEvidence('ANC 318/uL로 감소하였다.')).toBe(true);
    expect(hasObjectiveSevereEvidence('ANC: 420/uL, 열은 없음.')).toBe(true);
    expect(hasObjectiveSevereEvidence('ANC = 280')).toBe(true);
    expect(hasObjectiveSevereEvidence('ANC 5000')).toBe(false);
    expect(hasObjectiveSevereEvidence('ANC 5,000')).toBe(false);
    expect(hasObjectiveSevereEvidence('ANC 1200')).toBe(false);
    expect(hasObjectiveSevereEvidence('ANC < 500')).toBe(true);
  });

  test('이미 중대로 표시된 행이 있으면 형제 비중대 행의 표기를 보존한다', () => {
    const c = caseWith({
      detail: '합성약 F 복용 중 ANC 318로 감소하였다. 경미한 구역이 동반되었다.',
      adrRows: [
        { term: '호중구감소증', meddra: '', startDate: '', endDate: '', timeNote: '', outcome: '', sae: '중대 (의학적으로 중요)', action: '' },
        { term: '경미한 구역', meddra: '', startDate: '', endDate: '', timeNote: '', outcome: '', sae: '비중대', action: '' },
      ],
    });
    const fixed = reconcileAdrSeverity(c);
    expect(fixed.adrRows[0].sae).toBe('중대 (의학적으로 중요)');
    expect(fixed.adrRows[1].sae).toBe('비중대');
  });

  test('단답형 EMR 회복 표현은 인정하고 앞뒤 부정 문맥은 배제한다', () => {
    expect(hasExplicitRecoveryEvidence('10:45 증상 해소')).toBe(true);
    expect(hasExplicitRecoveryEvidence('10:30 subsided')).toBe(true);
    expect(hasExplicitRecoveryEvidence('15:07 소실')).toBe(true);
    expect(hasExplicitRecoveryEvidence('중단 후 발진 호전')).toBe(true);
    expect(hasExplicitRecoveryEvidence('회복 여부 확인 필요')).toBe(false);
    expect(hasExplicitRecoveryEvidence('미회복 확인')).toBe(false);
    expect(hasExplicitRecoveryEvidence('호전되지 않음')).toBe(false);
    expect(hasExplicitRecoveryEvidence('호전 없이 지속')).toBe(false);
  });

  test('비중대 표와 [중대한 이상사례] 검토의견이 동시에 남지 않는다', () => {
    const c = caseWith({
      detail: '합성약 C 투여 후 발진이 발생하였다. 호전 여부는 확인되지 않았다.',
      adrRows: [{ term: '발진', meddra: '', startDate: '2026-11-01', endDate: '', timeNote: '', outcome: '', sae: '비중대', action: '' }],
    });
    const fixed = reconcileOpinionSeverity('[중대한 이상사례] 합성약 C 투여 후 발진이 발생한 사례입니다.', c);
    expect(fixed).not.toContain('[중대한 이상사례]');
    expect(fixed).toContain('합성약 C');

    const serious = { ...c, adrRows: [{ ...c.adrRows[0], sae: '중대 (의학적으로 중요)' }] };
    const kept = reconcileOpinionSeverity('[중대한 이상사례] 중대한 경과입니다.', serious);
    expect(kept).toContain('[중대한 이상사례]');
  });

  test('리뷰 프롬프트는 사전 규칙 앵커링 없이 원문과 공식 문헌으로 자유 추론하게 한다', () => {
    const detail = '합성약 D 복용 후 두드러기가 발생하였으나 10:45경 증상이 해소되었다.';
    expect(hasExplicitRecoveryEvidence(detail)).toBe(true);
    const prompt = buildReportSystemPrompt({
      history: '',
      scope: 'review',
      reportConfig: DEFAULT_REPORT_CONFIG,
      userRefs: [],
      pathBCases: [],
      curCase: caseWith({
        detail,
        adrRows: [{ term: '두드러기', meddra: '', startDate: '2026-11-01', endDate: '', timeNote: '', outcome: '', sae: '비중대', action: '' }],
      }),
    });
    expect(prompt).not.toContain('이 값과 반대로 서술하지 말 것');
    expect(prompt).not.toContain('[규칙 엔진 사전 확인');
    expect(prompt).not.toContain('[사전 계산된 시간관계');
    expect(prompt).toContain('두드러기');
    expect(prompt).toContain('본문이 비어 있다고 서술하지 말고');
  });

  test('같은 (의심약, 이상반응) 쌍은 중복 생성되지 않는다', async () => {
    const c = caseWith({
      detail: '합성약 E 투여 후 발진이 발생하였다. 중단 후 발진이 회복되었다.',
      adrRows: [{ term: '발진', meddra: '', startDate: '2026-11-01', endDate: '', timeNote: '', outcome: '회복됨', sae: '비중대', action: '' }],
      suspectRows: [
        {
          drug: '합성약 E', kpicQuery: '합성약 E', dose: '', doseNote: '', freq: '', interval: '',
          startDate: '2026-11-01', endDate: '', indication: '', meddraCode: '', action: '투여중지',
          rechallenge: '모름', lot: '',
        },
      ],
      concomRows: [],
    });
    const duplicate = {
      id: 'ai_pair_0', term: '발진', drug: '합성약 E', who: 'Probable', kor: '7점 (Probable)',
      naranjo: '5점 (Probable)', ctcae: 'G2', sae: '비중대', outcome: '',
    };
    const pairs = await buildPairEvalsForCase(c, 'clinical', [duplicate, { ...duplicate, id: 'ai_pair_1' }]);
    expect(pairs).toHaveLength(1);
    expect(representativePair(pairs)?.who).toBe('Probable');
  });

  test('상단 대표 카드는 등급이 섞이면 AI·규칙과 관계없이 가장 높은 쌍을 쓰고, 매긴 쌍이 없으면 비운다', () => {
    const unanimous = [
      {
        id: 'p1', term: '두통', drug: '합성약 G', who: 'Possible (가능함)', kor: '3점 (Possible)',
        naranjo: '3점 (Possible)', ctcae: 'G1', sae: '비중대', outcome: '모름',
      },
      {
        id: 'p2', term: '두근거림', drug: '합성약 G', who: 'Possible (가능함)', kor: '3점 (Possible)',
        naranjo: '3점 (Possible)', ctcae: 'G1', sae: '비중대', outcome: '모름',
      },
    ];
    expect(representativePair(unanimous)?.who).toBe('Possible (가능함)');

    const mixed = [
      {
        id: 'm1', term: '저혈당', drug: '합성약 A', who: 'Certain (확실함)', kor: '13점 (Certain)',
        naranjo: '9점 (Definite)', ctcae: 'G3', sae: '중대 (의학적으로 중요)', outcome: '회복됨',
      },
      {
        id: 'm2', term: '발진', drug: '합성약 B', who: 'Probable (상당히 확실함)', kor: '7점 (Probable)',
        naranjo: '5점 (Probable)', ctcae: 'G2', sae: '비중대', outcome: '회복중',
      },
      {
        id: 'm3', term: '두통', drug: '합성약 B', who: 'Possible (가능함)', kor: '3점 (Possible)',
        naranjo: '3점 (Possible)', ctcae: 'G1', sae: '비중대', outcome: '모름',
      },
    ];
    expect(representativePair(mixed)?.id).toBe('m1');
    expect(representativePair([{ ...mixed[0], who: '미평가' }, mixed[2]])?.id).toBe('m3');
    expect(representativePair([{ ...mixed[0], who: '미평가' }])).toBeNull();
    // WHO가 같으면 한국형, Naranjo 순으로 높은 쌍이다.
    expect(representativePair([{ ...mixed[2], id: 'low' }, { ...mixed[2], id: 'high', kor: '4점 (Possible)' }])?.id).toBe('high');
  });

  test('ANC 단위 변환, 부정된 중대성·회복 표현, 본원 기록 공존 및 행별 중대성 격리를 검증한다', () => {
    expect(hasObjectiveSevereEvidence('혈액검사상 ANC 1.5 × 10^9/L 확인됨')).toBe(false);
    expect(hasObjectiveSevereEvidence('혈액검사상 ANC 0.38 × 10^9/L 감소')).toBe(true);
    expect(hasObjectiveSevereEvidence('무과립구증 없음. 역격리 불필요. 재입원 없음.')).toBe(false);

    expect(hasExplicitRecoveryEvidence('증상 해소 안 됨. 회복 안 됨. 해소 없음.')).toBe(false);
    expect(hasExplicitRecoveryEvidence('증상 해소 확인됨')).toBe(true);

    expect(
      hasNoLocalTreatmentRecord('환자 진술상 복용 후 발진 발생. 본원 투약기록으로 투여와 발진 경과 확인.'),
    ).toBe(false);

    const multi = caseWith({
      detail: '투약 후 ANC 318/uL 감소로 호중구감소증 발생. 경미한 구역 동반.',
      adrRows: [
        { term: '호중구감소증', meddra: '', startDate: '', endDate: '', timeNote: '', outcome: '', sae: '비중대', action: '' },
        { term: '구역', meddra: '', startDate: '', endDate: '', timeNote: '', outcome: '', sae: '비중대', action: '' },
      ],
    });
    const reconciled = reconcileAdrSeverity(multi);
    expect(reconciled.adrRows[0].sae).toBe('중대 (의학적으로 중요)');
    expect(reconciled.adrRows[1].sae).toBe('비중대');

    const fatalCase = caseWith({
      detail: '합성약 A 투여 후 이상반응으로 사망하였다.',
      adrRows: [{ term: '아나필락시스', meddra: '', startDate: '', endDate: '', timeNote: '', outcome: '사망', sae: '', action: '' }],
    });
    expect(reconcileOpinionSeverity('[중대한 이상사례] 합성약 A 투여 후 사망하였다.', fatalCase)).toContain('[중대한 이상사례]');
  });

  test('표의 최종 인과성(Unassessable · Naranjo 1점 등)과 검토의견의 상충 등급·점수를 선택 적용 시에만 일치시킨다', async () => {
    const mod = await import('../domain/evalChecklist');
    const reconcile = (mod as Record<string, unknown>).reconcileOpinionCausality as
      | ((opinion: string, evalSummary: AdrCase['evalSummary'], options?: { apply?: boolean }) => {
          opinion: string;
          warnings: string[];
          conflicts?: Array<{ field: string }>;
        })
      | undefined;
    expect(typeof reconcile).toBe('function');

    const conflictCase = caseWith({
      evalSummary: {
        ...createBlankCase().evalSummary,
        who: 'Unassessable (평가불가)',
        kor: '평가불가 (정보 부족)',
        naranjo: '평가불가 (정보 부족)',
      },
    });
    // 변경 전/후/사유: '시간적 관계가 불명확하나 ...'처럼 임상 근거 절이 결합된 문장은
    // PART A 허용 범위 축소에 따라 자동 치환하지 않고 확인 전용으로 보존한다.
    const whoOpinion = '시간적 관계가 불명확하나 WHO-UMC Possible로 판단되며 Naranjo 4점으로 평가됨.';
    const r1Warn = reconcile!(whoOpinion, conflictCase.evalSummary);
    expect(r1Warn.opinion).toBe(whoOpinion);
    expect(r1Warn.conflicts?.length).toBeGreaterThan(0);
    expect(r1Warn.warnings.length).toBeGreaterThan(0);
    const r1 = reconcile!(whoOpinion, conflictCase.evalSummary, { apply: true });
    expect(r1.opinion).toBe(whoOpinion);
    expect(r1.warnings.length).toBeGreaterThan(0);

    // 임상 근거 절이 없는 병렬 결론 문장은 WHO·Naranjo 모두 자동 동기화한다.
    const parallelOpinion = 'WHO-UMC Possible로 판단되며 Naranjo 4점으로 평가됨.';
    const r1Parallel = reconcile!(parallelOpinion, conflictCase.evalSummary, { apply: true });
    expect(r1Parallel.opinion).toContain('Unassessable');
    expect(r1Parallel.opinion).not.toMatch(/WHO-UMC\s*Possible/i);
    expect(r1Parallel.opinion).toContain('평가불가');
    expect(r1Parallel.opinion).not.toMatch(/Naranjo\s*4점/i);
    expect(r1Parallel.warnings.length).toBeGreaterThan(0);

    const scoreCase = caseWith({
      evalSummary: {
        ...createBlankCase().evalSummary,
        who: 'Possible (가능함)',
        kor: '3점 (Possible)',
        naranjo: '1점 (Possible)',
      },
    });
    const r2Warn = reconcile!(
      'WHO-UMC Possible이며 Naranjo 4점(Possible)으로 평가하였다.',
      scoreCase.evalSummary,
    );
    expect(r2Warn.opinion).toBe('WHO-UMC Possible이며 Naranjo 4점(Possible)으로 평가하였다.');
    const r2 = reconcile!(
      'WHO-UMC Possible이며 Naranjo 4점(Possible)으로 평가하였다.',
      scoreCase.evalSummary,
      { apply: true },
    );
    expect(r2.opinion).toContain('Naranjo 1점');
    expect(r2.opinion).not.toContain('4점');
    expect(r2.warnings.length).toBeGreaterThan(0);
  });

  test('등급을 동기화할 때 한글 괄호를 함께 바꾸고 다중 쌍 등급은 덮어쓰지 않는다', () => {
    const unassessable = {
      ...createBlankCase().evalSummary,
      who: 'Unassessable (평가불가)',
      kor: '평가불가 (정보 부족)',
      naranjo: '평가불가 (정보 부족)',
    };
    const synced = reconcileOpinionCausality(
      'WHO-UMC Possible (가능함)로 판단되며 Naranjo 4점(Possible)이다.',
      unassessable,
      { apply: true },
    );
    expect(synced.opinion).toContain('Unassessable (평가불가)');
    expect(synced.opinion).not.toContain('(가능함)');
    expect(synced.opinion).not.toMatch(/Naranjo\s*4점/);

    const mixedPairs = [
      {
        id: 'p1', term: '발진', drug: '합성약 A', who: 'Certain (확실함)', kor: '13점 (Certain)',
        naranjo: '9점 (Definite)', ctcae: 'G3', sae: '비중대', outcome: '',
      },
      {
        id: 'p2', term: '두통', drug: '합성약 B', who: 'Possible (가능함)', kor: '3점 (Possible)',
        naranjo: '3점 (Possible)', ctcae: 'G1', sae: '비중대', outcome: '',
      },
    ];
    const mixed = reconcileOpinionCausality(
      'WHO-UMC Probable (상당히 확실함)과 Naranjo 5점(Probable)으로 판단하였다.',
      { ...unassessable, who: 'Possible (가능함)', kor: '3점 (Possible)', naranjo: '3점 (Possible)', pairEvals: mixedPairs },
    );
    expect(mixed.opinion).toContain('WHO-UMC Probable (상당히 확실함)');
    expect(mixed.opinion).toContain('Naranjo 5점(Probable)');
    expect(mixed.warnings.join(' ')).toContain('쌍별 인과성 등급이 서로 달라');
  });

  test('한국형·Naranjo 동기화는 평가불가 쌍과 점수 쌍이 섞이면 덮어쓰지 않는다', () => {
    const pairs = [
      {
        id: 'p1', term: '발진', drug: '합성약 A', who: 'Unassessable (평가불가)',
        kor: '평가불가 (정보 부족)', naranjo: '평가불가 (정보 부족)', ctcae: '미평가', sae: '비중대', outcome: '',
      },
      {
        id: 'p2', term: '두통', drug: '합성약 B', who: 'Possible (가능함)',
        kor: '4점 (Possible)', naranjo: '4점 (Possible)', ctcae: 'G1', sae: '비중대', outcome: '',
      },
    ];
    const summary = {
      ...createBlankCase().evalSummary,
      who: 'Possible (가능함)',
      kor: '4점 (Possible)',
      naranjo: '4점 (Possible)',
      pairEvals: pairs,
    };
    const result = reconcileOpinionCausality(
      'WHO-UMC Possible (가능함)이며 한국형 6점 (Probable), Naranjo 3점 (Possible)으로 평가했다.',
      summary,
    );
    expect(result.opinion).toContain('한국형 6점 (Probable)');
    expect(result.opinion).toContain('Naranjo 3점 (Possible)');
    expect(result.warnings.join(' ')).toContain('쌍별 인과성 등급이 서로 달라');
  });

  test('시간적 선후관계가 없어도 한국형·Naranjo 공식 0점 합산 점수를 보존하고 자료 충분도를 분리한다', () => {
    const base = {
      temporalOk: null as boolean | null,
      dechallengeImproved: true as boolean | null,
      priorExposureAdr: null,
      concomCanExplain: null,
      nonDrugExplain: null,
      labelStatus: 'unknown' as const,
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
    const result = evaluateFactsLocalFallback(base, 'clinical');
    expect(result.who).toBe('Unassessable (평가불가)');
    expect(result.temporalState).toBe('missing_unverifiable');
    expect(result.dataSufficiency).toBe('insufficient');
    expect(result.kor).toBe('3점 (Possible)');
    expect(result.naranjo).toBe('1점 (Possible)');
  });

  test('본문 전언만 있는 평가 불가 사례에서도 AI 상향 등급을 보존하고 전언 안내 없이 규칙 등급과 대조한다', async () => {
    const c = caseWith({
      detail: '환자가 과거 타병원에서 합성약 A 복용 후 두드러기가 발생했다고 진술하였다. 본원 처방 및 투약 기록은 없다.',
      adrRows: [{ term: '두드러기', meddra: '', startDate: '', endDate: '', timeNote: '', outcome: '', sae: '', action: '' }],
      suspectRows: [
        {
          drug: '합성약 A', kpicQuery: '', dose: '', doseNote: '', freq: '', interval: '',
          startDate: '', endDate: '', indication: '', meddraCode: '', action: '알 수 없음',
          rechallenge: '모름', lot: '',
        },
      ],
    });
    const pairs = await buildPairEvalsForCase(c, 'clinical', [
      {
        id: 'ai_pair', term: '두드러기', drug: '합성약 A', who: 'Probable (상당히 확실함)',
        kor: '7점 (Probable)', naranjo: '5점 (Probable)', ctcae: 'G2', sae: '', outcome: '',
      },
    ]);
    expect(pairs).toHaveLength(1);
    expect(pairs[0].who).toBe('Probable (상당히 확실함)');
    expect(pairs[0].kor).toBe('7점 (Probable)');
    expect(pairs[0].naranjo).toBe('5점 (Probable)');
    expect(pairs[0].whoBlocked).toBeUndefined();
    expect(pairs[0].source).toBe('ai');
    expect(pairs[0].ruleWho).toBe('Unassessable (평가불가)');
    expect(pairs[0].gradeConflict).toContain('중단 후 경과를 알 수 없음');
    expect(pairs[0].gradeConflict).not.toContain('전언');

    // AI가 없는 규칙 전용 평가는 기존처럼 평가불가로 남는다.
    const ruleOnly = await buildPairEvalsForCase(c, 'clinical');
    expect(ruleOnly).toHaveLength(1);
    expect(ruleOnly[0].who).toBe('Unassessable (평가불가)');
    expect(ruleOnly[0].source).toBe('rule');
  });

  test('쌍 키는 전각·공백·대소문자 차이를 정규화해 같은 쌍으로 묶는다', () => {
    expect(normalizePairPart('  합성약  Ａ  ')).toBe('합성약 a');
    expect(pairKey('발진 ', '합성약  A')).toBe(pairKey('발진', '합성약 a'));
  });
});
