import { describe, expect, test } from 'vitest';
import { createBlankCase } from '../data/seedCases';
import { KOR_CHECKLIST_LABELS, NARANJO_CHECKLIST_LABELS } from '../domain/causalityScoring';
import type { AdrCase, AdrRow, ConcomRow, SuspectRow } from '../types/adr';
import {
  buildDefaultCtcaeGrades,
  deriveClinicalFacts,
  deriveClinicalFactsForPair,
  deriveDechallengeImproved,
  evaluateFactsLocalFallback,
  extractClauseAncReading,
  formatKorSummary,
  formatNaranjoSummary,
  inferObjectiveCtcaeFromCase,
  shortCtcaeLabel,
  shortNaranjoScore,
  shortWhoLabel,
} from '../domain/evalChecklist';

function adrRow(over: Partial<AdrRow>): AdrRow {
  return {
    term: '',
    meddra: '',
    startDate: '',
    endDate: '',
    timeNote: '',
    outcome: '',
    sae: '',
    action: '',
    ...over,
  };
}

function suspectRow(over: Partial<SuspectRow>): SuspectRow {
  return {
    drug: '',
    kpicQuery: '',
    dose: '',
    doseNote: '',
    freq: '',
    interval: '',
    startDate: '',
    endDate: '',
    indication: '',
    meddraCode: '',
    action: '',
    rechallenge: '',
    lot: '',
    ...over,
  };
}

function concomRow(over: Partial<ConcomRow>): ConcomRow {
  return {
    drug: '',
    kpicQuery: '',
    dose: '',
    doseNote: '',
    freq: '',
    interval: '',
    startDate: '',
    endDate: '',
    indication: '',
    meddraCode: '',
    action: '',
    note: '',
    ...over,
  };
}

function caseWith(over: Partial<AdrCase>): AdrCase {
  return {
    ...createBlankCase(),
    detail: 'ceftriaxone 투여 직후 저혈압이 발생하였고 투여 중단 후 혈압이 회복되었다.',
    ...over,
  };
}

describe('pair (의심약 × 이상반응) 단위 팩트 도출', () => {
  test('ADR 행의 중대성·결과 값을 기준으로 CTCAE/SAE 팩트를 만든다', () => {
    const c = caseWith({
      adrRows: [
        adrRow({ term: 'ceftriaxone 즉시형 과민반응', startDate: '2026-11-01', outcome: '회복됨', sae: '중대 (의학적으로 중요)', action: '투여중지' }),
        adrRow({ term: 'C. difficile 감염', startDate: '2026-11-15', outcome: '회복중', sae: '중대 (입원/연장)', action: '경구 반코마이신 시작' }),
      ],
      suspectRows: [suspectRow({ drug: 'ceftriaxone 2g IV', startDate: '2026-11-01', action: '투여중지', rechallenge: '재투여하지 않음' })],
      concomRows: [concomRow({ drug: 'norepinephrine ICU' })],
    });

    const ir = deriveClinicalFactsForPair(c, c.adrRows[0], c.suspectRows[0]);
    expect(ir.temporalOk).toBe(true);
    expect(ir.dechallengeImproved).toBeNull();
    expect(ir.ctcaeGrade).toBe(0); // SAE만으로 CTCAE 등급을 확정하지 않는다.
    expect(ir.saeMedicallyImportant).toBe(true);
    expect(ir.saeHospitalization).toBe(false);

    const cdi = deriveClinicalFactsForPair(c, c.adrRows[1], c.suspectRows[0]);
    expect(cdi.ctcaeGrade).toBe(0);
    expect(cdi.saeHospitalization).toBe(true);
    expect(cdi.temporalOk).toBe(true); // 11-01 투여 → 11-15 발현

    const severe = deriveClinicalFactsForPair(c, { ...c.adrRows[0], sae: '중대 (생명을 위협함)' }, null);
    expect(severe.ctcaeGrade).toBe(0);
    expect(deriveClinicalFactsForPair(c, { ...c.adrRows[0], sae: '사망' }, null).saeMedicallyImportant).toBe(true);
    expect(deriveClinicalFactsForPair(c, { ...c.adrRows[0], sae: '생명 위협' }, null).saeMedicallyImportant).toBe(true);
    const mild = deriveClinicalFactsForPair(c, { ...c.adrRows[0], sae: '비중대' }, null);
    expect(mild.ctcaeGrade).toBe(0);
  });

  test('의심약이 이상반응보다 늦게 시작했으면 시간적 선후관계를 위반으로 본다', () => {
    const c = caseWith({
      adrRows: [adrRow({ term: '발진', startDate: '2026-11-01', outcome: '호전됨', sae: '비중대' })],
      suspectRows: [suspectRow({ drug: '약 A', startDate: '2026-11-05', action: '투여중지', rechallenge: '' })],
    });
    expect(deriveClinicalFactsForPair(c, c.adrRows[0], c.suspectRows[0]).temporalOk).toBe(false);
    expect(deriveClinicalFactsForPair(c, c.adrRows[0], null).temporalOk).toBe(true);
  });

  test('라벨 문헌이 쌍의 의심약과 일치하면 labelStatus를 labeled로 계산한다', () => {
    const c = caseWith({
      adrRows: [adrRow({ term: '과민반응', startDate: '2026-11-01', sae: '중대 (의학적으로 중요)' })],
      suspectRows: [suspectRow({ drug: 'ceftriaxone 2g IV', startDate: '2026-11-01' })],
      evidence: [
        { drug: 'ceftriaxone', role: '의심약', status: '라벨', quote: 'anaphylaxis', sourceLabel: 'OpenFDA', url: '' },
      ],
    });
    expect(deriveClinicalFactsForPair(c, c.adrRows[0], c.suspectRows[0]).labelStatus).toBe('labeled');
    const noHit = caseWith({
      adrRows: [adrRow({ term: '과민반응', startDate: '2026-11-01', sae: '비중대' })],
      suspectRows: [suspectRow({ drug: 'vancomycin', startDate: '2026-11-01' })],
      evidence: [
        { drug: 'ceftriaxone', role: '의심약', status: '라벨', quote: 'anaphylaxis', sourceLabel: 'OpenFDA', url: '' },
      ],
    });
    expect(deriveClinicalFactsForPair(noHit, noHit.adrRows[0], noHit.suspectRows[0]).labelStatus).toBe('unknown');
  });
});

describe('보고서 전체 중대 보고 표시', () => {
  test('한 사건이라도 중대면 사례 단위 팩트가 중대로 계산된다 (비중대 사건과 섞여도)', () => {
    const c = caseWith({
      adrRows: [
        adrRow({ term: '발열', startDate: '2026-11-02', outcome: '회복됨', sae: '비중대' }),
        adrRow({ term: '저혈압', startDate: '2026-11-02', outcome: '회복됨', sae: '중대 (의학적으로 중요)' }),
      ],
      suspectRows: [suspectRow({ drug: 'ceftriaxone 2g IV', startDate: '2026-11-01', action: '투여중지' })],
    });
    const facts = deriveClinicalFacts(c);
    expect(facts).not.toBeNull();
    expect(facts?.saeMedicallyImportant).toBe(true);
    expect(facts?.ctcaeGrade).toBe(0);
  });

  test('모든 사건이 비중대면 사례 단위 중대성은 거짓이다', () => {
    const c = caseWith({
      adrRows: [adrRow({ term: '발열', startDate: '2026-11-02', outcome: '회복됨', sae: '비중대' })],
      suspectRows: [suspectRow({ drug: 'ceftriaxone 2g IV', startDate: '2026-11-01' })],
    });
    const facts = deriveClinicalFacts(c);
    expect(facts?.saeMedicallyImportant).toBe(false);
    expect(facts?.saeHospitalization).toBe(false);
    expect(facts?.ctcaeGrade).toBe(0);
  });
  test('명시적 용량변경없음 조치는 본문의 타 약제/PCA 중단 문구로 탈중단 호전(Probable)으로 과대 판정되지 않는다', () => {
    const c = caseWith({
      detail: '05:40 PCA 중단함. 07:10 합성진통서방정 투약, 10:16 오심 발현.',
      adrRows: [
        adrRow({ term: '오심', startDate: '2026-11-26', outcome: '회복됨', sae: '비중대', action: '용량변경없음' }),
        adrRow({ term: '발한(식은땀)', startDate: '', outcome: '모름', sae: '비중대', action: '알 수 없음' }),
      ],
      suspectRows: [
        suspectRow({ drug: '합성진통서방정 1T', startDate: '2026-11-26', action: '용량변경없음', rechallenge: '재투여하지 않음' }),
      ],
    });
    const wholeFacts = deriveClinicalFacts(c);
    expect(wholeFacts?.dechallengeImproved).toBeNull();

    const nauseaFacts = deriveClinicalFactsForPair(c, c.adrRows[0], c.suspectRows[0]);
    expect(nauseaFacts.dechallengeImproved).toBeNull();
    expect(nauseaFacts.temporalOk).toBe(true);

    const unconfirmedFacts = deriveClinicalFactsForPair(c, c.adrRows[1], c.suspectRows[0]);
    expect(unconfirmedFacts.temporalOk).toBeNull();
  });
});

describe('등급 표기 축약 헬퍼', () => {
  test('WHO/CTCAE/Naranjo 표기를 결합 표시용 짧은 값으로 줄인다', () => {
    expect(shortWhoLabel('Possible (가능함)')).toBe('Possible');
    expect(shortWhoLabel('Certain (확실함)')).toBe('Certain');
    expect(shortWhoLabel('미평가')).toBe('미평가');
    expect(shortCtcaeLabel('CTCAE G3 · 중대성(SAE) 해당')).toBe('G3');
    expect(shortCtcaeLabel('G4')).toBe('G4');
    expect(shortCtcaeLabel('')).toBe('미평가');
    expect(shortNaranjoScore('4점 (Possible)')).toBe('4점');
    expect(shortNaranjoScore('10점 (Definite)')).toBe('10점');
    expect(shortNaranjoScore('미평가')).toBe('미평가');
  });
});

describe('중단 후 호전(dechallengeImproved) 3상태 분리 및 로컬/백엔드 점수 일치', () => {
  test('표의 결과(회복됨/회복중/회복되지 않음)만으로는 중단 후 호전을 확정하지 않고 명시적 본문 경과로만 구분한다', () => {
    expect(deriveDechallengeImproved(true, '회복됨', '')).toBeNull();
    expect(deriveDechallengeImproved(true, '회복중', '')).toBeNull();
    expect(deriveDechallengeImproved(true, '회복되지 않음', '')).toBeNull();
    expect(deriveDechallengeImproved(true, '모름', '')).toBeNull();
    expect(deriveDechallengeImproved(true, '회복됨', '합성약A 중단 후 발진 호전.')).toBe(true);
    expect(deriveDechallengeImproved(true, '', '합성약A 중단. 이후 발진의 호전 여부는 미상.')).toBeNull();
    expect(deriveDechallengeImproved(true, '', '합성약A 중단 후에도 발진이 지속되어 호전 없음.')).toBe(false);
    expect(deriveDechallengeImproved(false, '회복됨', '중단 후 호전')).toBeNull();

    const unknownCase = caseWith({
      detail: '10월 1일 합성약A 투여, 10월 2일 발진 발생, 10월 3일 합성약A 중단. 이후 발진의 호전 여부는 미상.',
      adrRows: [adrRow({ term: '발진', startDate: '2026-10-02', outcome: '모름', sae: '비중대' })],
      suspectRows: [suspectRow({ drug: '합성약A', startDate: '2026-10-01', action: '투여중지', rechallenge: '재투여하지 않음' })],
    });
    expect(deriveClinicalFacts(unknownCase)?.dechallengeImproved).toBeNull();
    expect(deriveClinicalFactsForPair(unknownCase, unknownCase.adrRows[0], unknownCase.suspectRows[0]).dechallengeImproved).toBeNull();

    const notImprovedCase = caseWith({
      detail: '10월 1일 합성약A 투여, 10월 2일 발진 발생, 10월 3일 합성약A 투여중지.',
      adrRows: [adrRow({ term: '발진', startDate: '2026-10-02', outcome: '회복되지 않음', sae: '비중대' })],
      suspectRows: [suspectRow({ drug: '합성약A', startDate: '2026-10-01', action: '투여중지' })],
    });
    expect(deriveClinicalFacts(notImprovedCase)?.dechallengeImproved).toBeNull();
    expect(deriveClinicalFactsForPair(notImprovedCase, notImprovedCase.adrRows[0], notImprovedCase.suspectRows[0]).dechallengeImproved).toBeNull();

    const unknownActionCase = caseWith({
      detail: '다른 약제 중단 후 회복됨.',
      adrRows: [adrRow({ term: '발진', startDate: '2026-10-02', outcome: '회복됨', sae: '비중대' })],
      suspectRows: [suspectRow({ drug: '합성약B', startDate: '2026-10-01', action: '알 수 없음' })],
    });
    expect(deriveClinicalFacts(unknownActionCase)?.dechallengeImproved).toBeNull();
  });

  test('evaluateFactsLocalFallback은 causality.rs와 동일하게 호전 확인(+3)·호전 없음(-2)·미상(0) 및 감점을 계산한다', () => {
    const base = {
      temporalOk: true,
      dechallengeImproved: true as boolean | null,
      priorExposureAdr: false,
      concomCanExplain: false,
      nonDrugExplain: false,
      labelStatus: 'labeled' as const,
      rechallengeRecurred: null,
      specificTestPositive: null,
      placeboRecurred: null,
      toxicLevelDetected: null,
      doseDependent: true,
      objectiveEvidence: true,
      delayedAfterStop: false,
      firstDoseIrr: true,
      ctcaeGrade: 3,
      saeHospitalization: false,
      saeMedicallyImportant: true,
    };

    const improved = evaluateFactsLocalFallback(base, 'clinical');
    expect(improved.kor).toBe('11점 (Probable)');
    expect(improved.korItems[1].score).toBe(3);
    expect(improved.who).toBe('Probable (상당히 확실함)');

    const notImproved = evaluateFactsLocalFallback({ ...base, dechallengeImproved: false }, 'clinical');
    expect(notImproved.kor).toBe('6점 (Probable)');
    expect(notImproved.korItems[1].score).toBe(-2);
    expect(notImproved.korItems[1].state).toBe('no');
    expect(notImproved.who).toBe('Possible (가능함)');

    const unknown = evaluateFactsLocalFallback({ ...base, dechallengeImproved: null }, 'clinical');
    expect(unknown.kor).toBe('8점 (Probable)');
    expect(unknown.korItems[1].score).toBe(0);
    expect(unknown.korItems[1].state).toBe('na');
    expect(unknown.who).toBe('Possible (가능함)');

    const contra = evaluateFactsLocalFallback({
      ...base,
      temporalOk: false,
      dechallengeImproved: false,
      concomCanExplain: true,
      nonDrugExplain: true,
    }, 'clinical');
    expect(contra.korItems[0].score).toBe(-3);
    expect(contra.korItems[3].score).toBe(-3);
    expect(contra.korItems[4].score).toBe(-1);
    expect(contra.who).toBe('Unlikely (가능성 적음)');
  });
});

describe('합성 점수 경계와 조합 불변식', () => {
  const base = {
    temporalOk: null, dechallengeImproved: null, priorExposureAdr: null,
    concomCanExplain: null, nonDrugExplain: null, labelStatus: 'unknown' as const,
    rechallengeRecurred: null, specificTestPositive: null, placeboRecurred: null,
    toxicLevelDetected: null, doseDependent: null, objectiveEvidence: false,
    delayedAfterStop: false, firstDoseIrr: false, ctcaeGrade: 0,
    saeHospitalization: false, saeMedicallyImportant: false,
  };

  test('한국형과 Naranjo 등급은 각 경계의 양쪽에서 바뀐다', () => {
    const withTotal = (labels: readonly string[], score: number) =>
      labels.map((label, idx) => ({ label, state: 'na' as const, score: idx === 0 ? score : 0, note: '', locked: idx === 0 }));
    for (const [score, expected] of [[-1, 'Unlikely'], [1, 'Unlikely'], [2, 'Possible'], [5, 'Possible'], [6, 'Probable'], [11, 'Probable'], [12, 'Certain']] as const) {
      expect(formatKorSummary(withTotal(KOR_CHECKLIST_LABELS, score)), `한국형 ${score}`).toBe(`${score}점 (${expected})`);
    }
    for (const [score, expected] of [[-1, 'Doubtful'], [0, 'Doubtful'], [1, 'Possible'], [4, 'Possible'], [5, 'Probable'], [8, 'Probable'], [9, 'Definite']] as const) {
      expect(formatNaranjoSummary(withTotal(NARANJO_CHECKLIST_LABELS, score)), `Naranjo ${score}`).toBe(`${score}점 (${expected})`);
    }
  });

  test('세 상태 입력의 모든 조합에서 문항 점수와 합계가 일치한다', () => {
    const states = [true, false, null] as const;
    for (const temporal of states) for (const improved of states) for (const rechallenge of states) {
      for (const concom of states) for (const nonDrug of states) {
        const facts = { ...base, temporalOk: temporal, dechallengeImproved: improved,
          rechallengeRecurred: rechallenge, concomCanExplain: concom, nonDrugExplain: nonDrug };
        const label = JSON.stringify(facts);
        const result = evaluateFactsLocalFallback(facts, 'clinical');
        const tri = (value: boolean | null, yes: number, no: number) => value === true ? yes : value === false ? no : 0;
        const kor = tri(temporal, 3, -3) + tri(improved, 3, -2) + tri(rechallenge, 3, -2)
          + tri(concom, -3, 2) + tri(nonDrug, -1, 1);
        const alternative = concom === true || nonDrug === true ? -1 : concom === false && nonDrug === false ? 2 : 0;
        const naranjo = tri(temporal, 2, -1) + (improved === true ? 1 : 0) + tri(rechallenge, 2, -1) + alternative;
        expect(result.korItems.reduce((sum, item) => sum + item.score, 0), label).toBe(kor);
        expect(result.naranjoItems.reduce((sum, item) => sum + item.score, 0), label).toBe(naranjo);
        expect(result.kor, label).toBe(formatKorSummary(result.korItems));
        expect(result.naranjo, label).toBe(formatNaranjoSummary(result.naranjoItems));
        expect(result.dataSufficiency, label).toBeDefined();
      }
    }
  });
});

describe('CTCAE v6.0 보조 추론 및 등급 카드', () => {
  test('명시적 객관 근거로만 CTCAE v6.0 등급을 추론하고 단순 비중대 라벨만으로는 추론하지 않는다', () => {
    const blank = createBlankCase();
    const nonSeriousOnly: AdrCase = {
      ...blank,
      detail: '합성약 복용 후 경미한 불편감이 있었으나 상세 수치 기록이 없다.',
      adrRows: [adrRow({ term: '오심', sae: '비중대' })],
    };
    expect(inferObjectiveCtcaeFromCase(nonSeriousOnly)).toBeNull();

    const feverG2: AdrCase = {
      ...blank,
      detail: '투약 후 체온 39.4℃ 발열 발생.',
      adrRows: [adrRow({ term: '발열', sae: '비중대' })],
    };
    expect(inferObjectiveCtcaeFromCase(feverG2)?.grade).toBe(2);

    const agranulocytosisG3: AdrCase = {
      ...blank,
      detail: 'ANC 320/uL 확인되어 무과립구증으로 역격리 입원 치료함.',
      adrRows: [adrRow({ term: '무과립구증', sae: '중대 (의학적으로 중요)' })],
    };
    expect(inferObjectiveCtcaeFromCase(agranulocytosisG3)?.grade).toBe(3);

    const agranulocytosisG4: AdrCase = {
      ...blank,
      detail: 'ANC 80/uL 확인되어 무과립구증으로 역격리 입원 치료함.',
      adrRows: [adrRow({ term: '무과립구증', sae: '중대 (의학적으로 중요)' })],
    };
    expect(inferObjectiveCtcaeFromCase(agranulocytosisG4)?.grade).toBe(4);

    const fever12hG3: AdrCase = {
      ...blank,
      detail: '투약 후 체온 40.5℃ 발열이 12시간 지속됨.',
      adrRows: [adrRow({ term: '발열', sae: '비중대' })],
    };
    expect(inferObjectiveCtcaeFromCase(fever12hG3)?.grade).toBe(3);

    const fever30hG4: AdrCase = {
      ...blank,
      detail: '투약 후 체온 40.5℃ 발열이 30시간 지속됨.',
      adrRows: [adrRow({ term: '발열', sae: '비중대' })],
    };
    expect(inferObjectiveCtcaeFromCase(fever30hG4)?.grade).toBe(4);

    const nonActualEpinephrine: AdrCase = {
      ...blank,
      detail: '에피네프린 투여하지 않음. 아나필락시스 발생 시 에피네프린 투여하도록 교육함.',
      adrRows: [adrRow({ term: '두드러기', sae: '비중대' })],
    };
    expect(inferObjectiveCtcaeFromCase(nonActualEpinephrine)).toBeNull();

    const actualEpinephrine: AdrCase = {
      ...blank,
      detail: '아나필락시스 쇼크 발생하여 에피네프린 0.3mg 근육주사 투여함.',
      adrRows: [adrRow({ term: '아나필락시스 쇼크', sae: '중대 (생명위협)' })],
    };
    // 처치 이름만으로는 누구에게 왜 했는지 알 수 없어 등급을 만들지 않는다. 등급은 AI나 평가자가 정한다.
    expect(inferObjectiveCtcaeFromCase(actualEpinephrine)).toBeNull();

    const deathOutcome: AdrCase = {
      ...blank,
      detail: '경과 악화로 사망함.',
      adrRows: [adrRow({ term: '심정지', outcome: '사망', sae: '' })],
    };
    expect(inferObjectiveCtcaeFromCase(deathOutcome)?.grade).toBe(5);
  });

  test('buildDefaultCtcaeGrades는 ctcaeReason을 일치 등급 근거에 반영한다', () => {
    const c: AdrCase = {
      ...createBlankCase(),
      evalSummary: {
        ...createBlankCase().evalSummary,
        ctcae: 'CTCAE G2 · 비중대',
        ctcaeReason: 'CTCAE v6.0 기준 약물 중단 및 외래 경과 관찰',
      },
    };
    const grades = buildDefaultCtcaeGrades(c);
    const g2 = grades.find((g) => g.grade === 2);
    expect(g2?.state).toBe('ok');
    expect(g2?.note).toBe('CTCAE v6.0 기준 약물 중단 및 외래 경과 관찰');
  });

  test('CTCAE v6.0 ANC Grade 1(<1,500–1,000)·Grade 2(<1,000–500) 경계와 범위 밖 등급 방어를 검증한다', () => {
    const blank = createBlankCase();
    const ancNormal: AdrCase = {
      ...blank,
      detail: '투약 후 ANC 1800/uL 확인됨.',
      adrRows: [adrRow({ term: '혈액검사 변화', sae: '비중대' })],
    };
    expect(inferObjectiveCtcaeFromCase(ancNormal)).toBeNull();

    const ancG1: AdrCase = {
      ...blank,
      detail: '투약 후 ANC 1200/uL 확인됨.',
      adrRows: [adrRow({ term: '호중구 감소', sae: '비중대' })],
    };
    expect(inferObjectiveCtcaeFromCase(ancG1)?.grade).toBe(1);

    const ancG2: AdrCase = {
      ...blank,
      detail: '투약 후 ANC 750/uL 확인됨.',
      adrRows: [adrRow({ term: '호중구 감소', sae: '비중대' })],
    };
    expect(inferObjectiveCtcaeFromCase(ancG2)?.grade).toBe(2);

    expect(inferObjectiveCtcaeFromCase({
      ...blank,
      detail: 'ANC 1000/uL 확인됨.',
      adrRows: [adrRow({ term: '호중구 감소', sae: '비중대' })],
    })?.grade).toBe(1);
    expect(inferObjectiveCtcaeFromCase({
      ...blank,
      detail: 'ANC 1000 미만 확인됨.',
      adrRows: [adrRow({ term: '호중구 감소', sae: '비중대' })],
    })?.grade).toBe(2);
    expect(inferObjectiveCtcaeFromCase({
      ...blank,
      detail: 'ANC <1000/uL 확인됨.',
      adrRows: [adrRow({ term: '호중구 감소', sae: '비중대' })],
    })?.grade).toBe(2);
    expect(inferObjectiveCtcaeFromCase({
      ...blank,
      detail: 'ANC 1500 미만 확인됨.',
      adrRows: [adrRow({ term: '호중구 감소', sae: '비중대' })],
    })?.grade).toBe(1);

    const baseFacts = {
      temporalOk: true,
      dechallengeImproved: true,
      priorExposureAdr: null,
      concomCanExplain: false,
      nonDrugExplain: false,
      labelStatus: 'unknown' as const,
      rechallengeRecurred: null,
      specificTestPositive: null,
      placeboRecurred: null,
      toxicLevelDetected: null,
      doseDependent: null,
      objectiveEvidence: false,
      delayedAfterStop: false,
      firstDoseIrr: false,
      ctcaeGrade: 6,
      saeHospitalization: false,
      saeMedicallyImportant: false,
    };
    expect(evaluateFactsLocalFallback(baseFacts, 'clinical').ctcae).toBe('CTCAE 미평가 · 비중대');
    expect(evaluateFactsLocalFallback({ ...baseFacts, ctcaeGrade: -1 }, 'clinical').ctcae).toBe('CTCAE 미평가 · 비중대');
  });
});

describe('WHO-UMC 공식 Probable 배제 기준 및 팩트 도출 일관성', () => {
  const baseFacts = {
    temporalOk: true,
    dechallengeImproved: true,
    priorExposureAdr: null,
    concomCanExplain: false as boolean | null,
    nonDrugExplain: false as boolean | null,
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

  test('WHO-UMC Probable은 concomCanExplain과 nonDrugExplain이 모두 명시적 false일 때만 부여된다', () => {
    expect(evaluateFactsLocalFallback(baseFacts, 'clinical').who).toBe('Probable (상당히 확실함)');
    expect(evaluateFactsLocalFallback({ ...baseFacts, concomCanExplain: null }, 'clinical').who).toBe('Possible (가능함)');
    expect(evaluateFactsLocalFallback({ ...baseFacts, nonDrugExplain: null }, 'clinical').who).toBe('Possible (가능함)');
    expect(evaluateFactsLocalFallback({ ...baseFacts, concomCanExplain: null }, 'strict').who).toBe('Possible (가능함)');
    expect(evaluateFactsLocalFallback({ ...baseFacts, nonDrugExplain: null }, 'strict').who).toBe('Possible (가능함)');
  });

  test('deriveClinicalFacts와 Pair 도출은 행 존재만으로 시간관계·객관적 증거·대체원인 배제를 가정하지 않는다', () => {
    const subjectiveOnly = caseWith({
      detail: '환자가 복부 불편감을 호소하였으며 특이 검사는 시행하지 않았고 이후 경과 관찰 중이다.',
      adrRows: [adrRow({ term: '복통', startDate: '', outcome: '', sae: '비중대' })],
      suspectRows: [suspectRow({ drug: '합성약 A', startDate: '', action: '투여중지' })],
    });
    const subjFacts = deriveClinicalFacts(subjectiveOnly);
    expect(subjFacts?.temporalOk).toBeNull();
    expect(subjFacts?.concomCanExplain).toBeNull();
    expect(subjFacts?.nonDrugExplain).toBeNull();
    expect(subjFacts?.objectiveEvidence).toBe(false);

    const subjPair = deriveClinicalFactsForPair(subjectiveOnly, subjectiveOnly.adrRows[0], subjectiveOnly.suspectRows[0]);
    expect(subjPair.temporalOk).toBeNull();
    expect(subjPair.objectiveEvidence).toBe(false);

    const excludedAndObjective = caseWith({
      detail:
        '2026-11-01 합성약 A 단독 투여 후 2026-11-02 체온 38.6℃ 발열 및 BP 90/60 측정됨. 기저질환 및 감염 등 다른 원인은 배제되었으며 호전되어 퇴원함.',
      adrRows: [adrRow({ term: '발열', startDate: '2026-11', outcome: '회복됨', sae: '비중대' })],
      suspectRows: [suspectRow({ drug: '합성약 A', startDate: '2026-11-01', action: '투여중지' })],
    });
    const whole = deriveClinicalFacts(excludedAndObjective);
    expect(whole?.temporalOk).toBe(true);
    expect(whole?.concomCanExplain).toBe(false);
    expect(whole?.nonDrugExplain).toBe(false);
    expect(whole?.objectiveEvidence).toBe(true);
    expect(whole?.delayedAfterStop).toBe(false);

    const partialInverted = caseWith({
      detail: '약물 중단.',
      adrRows: [adrRow({ term: '발진', startDate: '2026-10', outcome: '회복됨', sae: '비중대' })],
      suspectRows: [suspectRow({ drug: '합성약 A', startDate: '2026-11', action: '투여중지' })],
    });
    expect(deriveClinicalFacts(partialInverted)?.temporalOk).toBe(false);
    expect(deriveClinicalFactsForPair(partialInverted, partialInverted.adrRows[0], partialInverted.suspectRows[0]).temporalOk).toBe(false);

    const postDischargeRelapse = caseWith({
      detail: '투여 중단 후 퇴원 후 3일째 지연 발진 재발로 내원함.',
      adrRows: [adrRow({ term: '지연 발진', startDate: '2026-11-10', outcome: '회복중', sae: '비중대' })],
      suspectRows: [suspectRow({ drug: '합성약 A', startDate: '2026-11-01', action: '투여중지' })],
    });
    expect(deriveClinicalFacts(postDischargeRelapse)?.delayedAfterStop).toBe(true);

    // 대조절의 다른 병용약 배제 문구가 원인 가능 병용약을 가리지 않아야 한다.
    const mixedConcomClause = caseWith({
      detail: '병용약 A는 배제되었으나 병용약 B가 원인일 수 있다. 기저질환은 배제됨.',
      adrRows: [adrRow({ term: '발진', startDate: '2026-11-02', outcome: '회복됨', sae: '비중대' })],
      suspectRows: [suspectRow({ drug: '합성약 A', startDate: '2026-11-01', action: '투여중지' })],
    });
    const mixedConcomFacts = deriveClinicalFacts(mixedConcomClause);
    expect(mixedConcomFacts?.concomCanExplain).toBe(true);
    expect(mixedConcomFacts?.nonDrugExplain).toBe(false);

    // 미시행·예정 검사는 객관적 증거로 인정하지 않는다.
    const plannedExamsOnly = caseWith({
      detail: '복통 호소하여 CT 미시행 및 MRI 검사 예정으로 경과 관찰함.',
      adrRows: [adrRow({ term: '복통', startDate: '2026-11-02', outcome: '회복중', sae: '비중대' })],
      suspectRows: [suspectRow({ drug: '합성약 A', startDate: '2026-11-01', action: '투여중지' })],
    });
    expect(deriveClinicalFacts(plannedExamsOnly)?.objectiveEvidence).toBe(false);

    // 쌍별 도출은 다른 이상반응 쌍의 대체 원인 문장을 현재 쌍으로 누수시키지 않는다.
    const pairScopedCase = caseWith({
      detail: '2026-11-01 합성약 A 투여 후 발진 및 오심 발생. 중단 후 모두 회복됨. 발진은 동반 감염이 원인일 수 있다. 오심은 병용약 및 기저질환이 배제되었다.',
      adrRows: [
        adrRow({ term: '발진', startDate: '2026-11-02', outcome: '회복됨', sae: '비중대' }),
        adrRow({ term: '오심', startDate: '2026-11-02', outcome: '회복됨', sae: '비중대' }),
      ],
      suspectRows: [suspectRow({ drug: '합성약 A', startDate: '2026-11-01', action: '투여중지' })],
    });
    const rashPair = deriveClinicalFactsForPair(pairScopedCase, pairScopedCase.adrRows[0], pairScopedCase.suspectRows[0]);
    const nauseaPair = deriveClinicalFactsForPair(pairScopedCase, pairScopedCase.adrRows[1], pairScopedCase.suspectRows[0]);
    expect(rashPair.nonDrugExplain).toBe(true);
    expect(nauseaPair.nonDrugExplain).toBe(false);
    expect(nauseaPair.concomCanExplain).toBe(false);
    expect(evaluateFactsLocalFallback(nauseaPair, 'clinical', pairScopedCase).who).toBe('Probable (상당히 확실함)');
  });
});

describe('locked checklist preservation', () => {
  test('local fallback keeps locked kor and naranjo items and recomputes the rest', () => {
    const c = caseWith({
      id: 'lock_synth',
      detail: '2026-11-01 합성약 A 투여 후 발진이 발생했고 투여 중단 후 회복되었다.',
      adrRows: [adrRow({ term: '발진', startDate: '2026-11-02', outcome: '회복됨', sae: '비중대' })],
      suspectRows: [suspectRow({ drug: '합성약 A', startDate: '2026-11-01', action: '투여중지' })],
    });
    const facts = deriveClinicalFacts(c);
    expect(facts).not.toBeNull();
    if (!facts) return;
    const base = evaluateFactsLocalFallback(facts, 'clinical', c);
    const lockedKor = {
      ...base.korItems[0],
      state: 'no' as const,
      score: -3,
      note: '수동 수정 메모',
      locked: true,
    };
    const lockedNaranjo = {
      ...base.naranjoItems[9],
      state: 'ok' as const,
      score: 1,
      note: '수동 나란조 메모',
      locked: true,
    };
    const prev = {
      ...c,
      evalSummary: { ...c.evalSummary, korItems: [lockedKor], naranjoItems: [lockedNaranjo] },
    };
    const next = evaluateFactsLocalFallback(facts, 'clinical', prev);
    expect(next.korItems[0]).toMatchObject({
      state: 'no',
      score: -3,
      note: '수동 수정 메모',
      locked: true,
    });
    expect(next.korItems[1].locked).toBe(false);
    const korTotal = next.korItems.reduce((sum, item) => sum + item.score, 0);
    expect(next.kor).toBe(formatKorSummary(next.korItems));
    expect(next.kor).toContain(`${korTotal}점`);
    expect(next.naranjoItems[9]).toMatchObject({
      state: 'ok',
      score: 1,
      note: '수동 나란조 메모',
      locked: true,
    });
    expect(next.naranjoItems[0].locked).toBe(false);
    const naranjoTotal = next.naranjoItems.reduce((sum, item) => sum + item.score, 0);
    expect(next.naranjo).toBe(formatNaranjoSummary(next.naranjoItems));
    expect(next.naranjo).toContain(`${naranjoTotal}점`);
  });
});

describe('ANC upper-bound parsing', () => {
  test.each([
    ['ANC ≤100', 100],
    ['ANC <100', 100],
    ['ANC ≤500', 500],
    ['ANC <500', 500],
    ['ANC ≤1000', 1000],
    ['ANC <1000', 1000],
    ['ANC ≤1500', 1500],
    ['ANC <1500', 1500],
    ['ANC 1000', 1000],
  ])('parses %s as %i', (text, expected) => {
    expect(extractClauseAncReading(text)?.value).toBe(expected);
  });

  test.each([
    ['호중구 수 100 이하', 100],
    ['호중구 수 100 미만', 100],
    ['호중구 수 500 이하', 500],
    ['호중구 수 500 미만', 500],
    ['호중구 수 1000 이하', 1000],
    ['호중구 수 1000 미만', 1000],
    ['호중구 수 1500 이하', 1500],
    ['호중구 수 1500 미만', 1500],
    ['절대 호중구 1000 이하', 1000],
    ['절대 호중구 1000 미만', 1000],
  ])('parses Korean %s as %i', (text, expected) => {
    expect(extractClauseAncReading(text)?.value).toBe(expected);
  });

  test('converts x10^3/uL and K/uL units to cells/uL', () => {
    expect(extractClauseAncReading('ANC 0.8 ×10³/µL')?.value).toBe(800);
    expect(extractClauseAncReading('ANC 0.5 x 10^9/L')?.value).toBe(500);
    expect(extractClauseAncReading('ANC 1.2 K/uL')?.value).toBe(1200);
    expect(extractClauseAncReading('호중구 수 0.8 ×10³/µL')?.value).toBe(800);
  });

  test('excludes percent values from ANC counts', () => {
    expect(extractClauseAncReading('ANC 30%')).toBeNull();
    expect(extractClauseAncReading('호중구 수 30%')).toBeNull();
  });

  test('distinguishes measured values from upper-bound notation', () => {
    expect(extractClauseAncReading('ANC 1000')).toEqual({ value: 1000, bound: 'measured' });
    expect(extractClauseAncReading('ANC ≤1000')).toEqual({ value: 1000, bound: 'upper-inclusive' });
    expect(extractClauseAncReading('ANC <1000')).toEqual({ value: 1000, bound: 'upper-exclusive' });
    expect(extractClauseAncReading('호중구 수 1000 이하')).toEqual({ value: 1000, bound: 'upper-inclusive' });
    expect(extractClauseAncReading('호중구 수 1000 미만')).toEqual({ value: 1000, bound: 'upper-exclusive' });
    expect(extractClauseAncReading('호중구 수 0.8 ×10³/µL')).toEqual({ value: 800, bound: 'measured' });
  });

  test.each([
    ['ANC ≤100', 3],
    ['ANC <100', 4],
    ['ANC ≤500', 2],
    ['ANC <500', 3],
    ['ANC ≤1000', 1],
    ['ANC <1000', 2],
    ['ANC ≤1500', null],
    ['ANC <1500', 1],
    ['호중구 수 1000 이하', 1],
    ['호중구 수 1000 미만', 2],
    ['호중구 수 <= 1,000', 1],
    ['ANC < 1000.5', 1],
    ['ANC 450, 합성 기록', 3],
    ['호중구 수 -1000', null],
    ['호중구 수 검사 2회', null],
    ['호중구 수 2월 재검', null],
    ['ANC 0.8 ×10^6/L', null],
    ['ANC 0.8 ×10^9/mL', null],
  ])('determines the CTCAE grade for %s as %s', (text, expected) => {
    const blank = createBlankCase();
    const result = inferObjectiveCtcaeFromCase({
      ...blank,
      detail: text,
      adrRows: [adrRow({ term: '호중구 감소', sae: '비중대' })],
    });
    expect(result?.grade ?? null).toBe(expected);
  });
});

test('Rust causality.rs와 같은 CTCAE·SAE·EMR 라벨 문구와 분기를 쓴다', () => {
  const blank = createBlankCase();
  const facts = {
    ...(deriveClinicalFacts({
      ...blank,
      isBlank: false,
      detail: '합성약 A 투여 후 발진이 발생하였다.',
      adrRows: [adrRow({ term: '발진', sae: '중대 (의학적으로 중요)' })],
    }) as NonNullable<ReturnType<typeof deriveClinicalFacts>>),
    firstDoseIrr: false,
    rechallengeRecurred: true,
  };
  const strict = evaluateFactsLocalFallback(facts, 'strict');
  expect(strict.ctcae).toBe('CTCAE 미평가 · 중대성(SAE) 검토');
  expect(strict.emrBox).toBe('주의 경고 라벨 등록 검토 (보수적 규제 기준)');

  const irr = evaluateFactsLocalFallback(
    { ...facts, firstDoseIrr: true, rechallengeRecurred: null },
    'clinical',
  );
  expect(irr.emrBox).toBe('');
  expect(irr.emrBox).not.toContain('1차 주입 특이 IRR');

  const plain = evaluateFactsLocalFallback(
    { ...facts, firstDoseIrr: false, rechallengeRecurred: null },
    'clinical',
  );
  expect(plain.emrBox).toBe('');
});
