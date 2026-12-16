import { describe, expect, test } from 'vitest';
import { createBlankCase } from '../data/seedCases';
import type { AdrCase } from '../types/adr';
import type { ClinicalFactsPayload } from '../services/tauri/clinical';
import { computeWhoGrade } from '../domain/causalityRules';
import { deriveClinicalFacts, evaluateFactsLocalFallback } from '../domain/evalChecklist';

/**
 * 약물상호작용 인과성 축 합성 재현.
 * A약이 신기능을 떨어뜨려 B약 이상반응의 조건을 만든 사례에서
 * 병용약 단독 설명으로 B의 등급이 깎이면 안 된다.
 * 공식 근거: ICH E2B(R3) interacting 역할(전부 suspect 취급),
 * Naranjo Q5·한국형 병용약 항목의 "단독으로 설명" 문구.
 */
function baseFacts(over: Partial<ClinicalFactsPayload> = {}): ClinicalFactsPayload {
  return {
    temporalOk: true,
    temporalState: 'plausible_dated',
    dechallengeImproved: true,
    priorExposureAdr: null,
    concomCanExplain: true,
    nonDrugExplain: false,
    labelStatus: 'unknown',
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
    ...over,
  };
}

describe('상호작용 기여 축 — 등급 로직', () => {
  test('알려진 상호작용(known)은 병용약 단독 설명으로 깎지 않고 배제와 동일하게 취급한다', () => {
    const facts = baseFacts({ interactionContribution: 'known' });
    expect(computeWhoGrade(facts)).toBe('Probable (상당히 확실함)');
    const evaluated = evaluateFactsLocalFallback(facts, 'clinical');
    expect(evaluated.korItems[3].score).toBe(2);
    expect(evaluated.naranjoItems[4].score).toBe(2);
  });

  test('의심 상호작용(suspected)은 감점만 중립화하고 가점·Probable 게이트는 주지 않는다', () => {
    const facts = baseFacts({ interactionContribution: 'suspected' });
    expect(computeWhoGrade(facts)).toBe('Possible (가능함)');
    const evaluated = evaluateFactsLocalFallback(facts, 'clinical');
    expect(evaluated.korItems[3].score).toBe(0);
    expect(evaluated.naranjoItems[4].score).toBe(0);
  });

  test('상호작용 없음(none/미지정)은 기존 병용약 단독 설명 감점을 유지한다', () => {
    for (const facts of [baseFacts(), baseFacts({ interactionContribution: 'none' })]) {
      expect(computeWhoGrade(facts)).toBe('Possible (가능함)');
      const evaluated = evaluateFactsLocalFallback(facts, 'clinical');
      expect(evaluated.korItems[3].score).toBe(-3);
      expect(evaluated.naranjoItems[4].score).toBe(-1);
    }
  });

  test('상호작용 축은 병용약 배제 케이스보다 등급을 더 올리지 않는다', () => {
    const excluded = evaluateFactsLocalFallback(
      baseFacts({ concomCanExplain: false }),
      'clinical',
    );
    const known = evaluateFactsLocalFallback(
      baseFacts({ interactionContribution: 'known' }),
      'clinical',
    );
    expect(known.kor).toBe(excluded.kor);
    expect(known.naranjo).toBe(excluded.naranjo);
    expect(known.who).toBe(excluded.who);
  });
});

function interactionCase(over: Partial<AdrCase>): AdrCase {
  const blank = createBlankCase();
  return {
    ...blank,
    title: '합성 상호작용 사례',
    detail:
      '합성약 A 투여 후 크레아티닌 상승과 신기능 저하가 있었고, 이후 합성약 B 투여 뒤 이상반응이 발생하였다. B 중단 후 호전되었다.',
    adrRows: [
      {
        term: '합성 이상반응', meddra: '', startDate: '', endDate: '', timeNote: '',
        outcome: '회복중', sae: '', action: '',
      },
    ],
    suspectRows: [
      {
        drug: '합성약 B', kpicQuery: '', dose: '', doseNote: '', freq: '', interval: '',
        startDate: '', endDate: '', indication: '', meddraCode: '', action: '투여중지',
        rechallenge: '', lot: '',
      },
    ],
    concomRows: [
      {
        drug: '합성약 A', kpicQuery: '', dose: '', doseNote: '', freq: '', interval: '',
        startDate: '', endDate: '', indication: '', meddraCode: '', action: '',
        note: '상호작용 상대약 — 신기능 저하로 B 반응 조건 형성',
      },
    ],
    ...over,
  };
}

describe('상호작용 기여 축 — 사실 도출', () => {
  test('병용약 비고의 상호작용 상대약 역할 기록에서 suspected를 도출한다', () => {
    expect(deriveClinicalFacts(interactionCase({}))?.interactionContribution).toBe('suspected');
  });

  test('허가사항·문헌 근거에 상호작용이 확인되면 known으로 올린다', () => {
    const withEvidence = interactionCase({
      evidence: [
        {
          drug: '합성약 B',
          role: '의심약',
          status: '라벨',
          quote: '신기능 저하 환자에서 합성약 A와의 상호작용으로 이상반응 위험이 증가할 수 있다.',
          sourceLabel: '합성 허가사항',
          url: '',
        },
      ],
    });
    expect(deriveClinicalFacts(withEvidence)?.interactionContribution).toBe('known');
  });

  test('상호작용 주의 수준의 비고만으로는 축을 켜지 않는다', () => {
    const cautionOnly = interactionCase({});
    cautionOnly.concomRows = cautionOnly.concomRows.map((row) => ({
      ...row,
      note: '상호작용·감별 주의',
    }));
    cautionOnly.detail = '합성약 B 투여 뒤 이상반응이 발생하였다. B 중단 후 호전되었다.';
    expect(deriveClinicalFacts(cautionOnly)?.interactionContribution ?? 'none').toBe('none');
  });
});
