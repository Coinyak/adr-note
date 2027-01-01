import { describe, expect, test } from 'vitest';
import { createBlankCase } from '../data/seedCases';
import { applyFactAnswerOverrides, NO_ANSWER_OVERRIDES } from '../domain/clinicalFactAuthority';
import { deriveDechallengeEvidence, deriveDechallengeImproved } from '../domain/dechallengeFacts';
import { deriveClinicalFacts, deriveClinicalFactsForPair, selectPairScopedDetail } from '../domain/temporalFacts';
import { needsDetailDistill } from '../utils/detailDistill';
import { deriveCaseFactsWithSources } from '../workspace/scopedFactAuthority';
import type { AdrCase, EditQuestionItem } from '../types/adr';

const makePairCase = (detail: string, action = '투여중지', outcome = '알 수 없음'): AdrCase => ({
  ...createBlankCase(),
  id: 'synth_fmt_inv',
  isBlank: false,
  rawEmr: '',
  detail,
  adrRows: [{
    term: '발진',
    startDate: '2026-01-01',
    endDate: '',
    outcome,
    sae: '비중대',
    action: '',
    meddra: '',
    timeNote: '',
  }],
  suspectRows: [{
    drug: '합성약 가',
    startDate: '2026-01-01',
    endDate: action === '투여중지' ? '2026-01-02' : '',
    action,
    rechallenge: '모름',
    dose: '',
    freq: '',
    indication: '',
    meddraCode: '',
    doseNote: '',
    interval: '',
    kpicQuery: '',
    lot: '',
  }],
});

describe('서식·개행 변경에 흔들리지 않는 중단 후 호전 규칙 계산 (4C)', () => {
  test('한 줄과 두 줄(중단 후 뒤 단일 개행)에서 K2·N3·권위근거·자동정리 여부가 동일하다', () => {
    const oneLine = makePairCase('1/2 11:00 합성약 가 투여 중단 후 1/3 12:00 발진 호전.');
    const twoLine = makePairCase('1/2 11:00 합성약 가 투여 중단 후\n1/3 12:00 발진 호전.');

    const f1 = deriveClinicalFactsForPair(oneLine, oneLine.adrRows[0], oneLine.suspectRows[0]);
    const f2 = deriveClinicalFactsForPair(twoLine, twoLine.adrRows[0], twoLine.suspectRows[0]);
    const b1 = deriveCaseFactsWithSources(oneLine)!;
    const b2 = deriveCaseFactsWithSources(twoLine)!;

    expect(f1.dechallengeImproved).toBe(true);
    expect(f1.discontinuationImproved).toBe(true);
    expect(f2.dechallengeImproved).toBe(true);
    expect(f2.discontinuationImproved).toBe(true);
    expect(b1.authoritativeFacts.dechallengeImproved).toBeNull();
    expect(b2.authoritativeFacts.dechallengeImproved).toBeNull();
    expect(needsDetailDistill(oneLine)).toBe(false);
    expect(needsDetailDistill(twoLine)).toBe(false);
  });

  test('마침표·빈 줄·타 약물 행이 개행 사이에 있으면 무분별하게 합치지 않는다', () => {
    expect(deriveDechallengeImproved(true, '알 수 없음', '1/2 합성약 가 중단.\n1/3 발진 호전.', '발진')).toBeNull();
    expect(deriveDechallengeImproved(true, '알 수 없음', '1/2 합성약 가 중단 후\n\n1/3 발진 호전.', '발진')).toBeNull();

    const twoDrug: AdrCase = {
      ...makePairCase('합성약 가 중단 후\n합성약 나 중단 후 발진 호전.'),
      suspectRows: [
        makePairCase('').suspectRows[0],
        { ...makePairCase('').suspectRows[0], drug: '합성약 나' },
      ],
    };
    const scopedA = selectPairScopedDetail(twoDrug, '발진', '합성약 가');
    // '합성약 나 중단 후 발진 호전'은 현재 이상반응 '발진'을 언급하므로 selectPairScopedDetail에는 남지만,
    // 약물 범위 판별(classifyDrugClause)에서 타 약물 절이 차단되어 '합성약 가'는 null, '합성약 나'는 true다.
    expect(scopedA).toContain('합성약 나');
    expect(deriveClinicalFactsForPair(twoDrug, twoDrug.adrRows[0], twoDrug.suspectRows[0]).dechallengeImproved).toBeNull();
    expect(deriveClinicalFactsForPair(twoDrug, twoDrug.adrRows[0], twoDrug.suspectRows[1]).dechallengeImproved).toBe(true);
  });

  test('4C 반례군: 타 약물·회고·중단 전 호전·감량/중단·상충·무관 삽입·부정/미상/사용자 답변을 구분한다', () => {
    // 1. 감량 후 호전 + 완전 중단 후 추가 경과 미상
    expect(deriveDechallengeEvidence(true, '알 수 없음', '감량 후 발진 호전.\n완전 중단 후 경과 미상.', '발진')).toEqual({
      anyDechallengeImproved: true,
      discontinuationImproved: null,
      doseReductionImproved: true,
    });

    // 2. 감량 후 호전 + 완전 중단 후 추가 호전(소실)
    expect(deriveDechallengeEvidence(true, '회복됨', '감량 후 발진 호전.\n완전 중단 후\n발진 소실.', '발진')).toEqual({
      anyDechallengeImproved: true,
      discontinuationImproved: true,
      doseReductionImproved: true,
    });

    // 3. 감량 후 미호전 + 완전 중단 후 호전 -> K2 true, N3 true
    expect(deriveDechallengeEvidence(true, '회복중', '감량 후 발진 미호전. 완전 중단 후 발진 호전.', '발진')).toEqual({
      anyDechallengeImproved: true,
      discontinuationImproved: true,
      doseReductionImproved: null,
    });

    // 4. 감량 후 호전 + 완전 중단 후 미호전 -> K2 null(충돌 보류), N3 false
    expect(deriveDechallengeEvidence(true, '알 수 없음', '감량 후 발진 호전. 완전 중단 후 발진 미호전.', '발진')).toEqual({
      anyDechallengeImproved: null,
      discontinuationImproved: false,
      doseReductionImproved: true,
    });

    // 5. 1차 중단 호전 vs 2차 중단 후 미상 회고 (기존 한 줄/두 줄 계약 모두 보류)
    expect(deriveDechallengeEvidence(true, '알 수 없음', '1차 중단 후 발진 호전. 2차 중단 후 발진 호전 여부 미상.', '발진').discontinuationImproved).toBeNull();
    expect(deriveDechallengeEvidence(true, '알 수 없음', '1차 중단 후\n발진 호전.\n2차 중단 후\n발진 호전 여부 미상.', '발진').discontinuationImproved).toBeNull();

    // 6. 중단 전 이미 호전
    expect(deriveDechallengeEvidence(true, '알 수 없음', '중단 전 발진 이미 호전.', '발진').anyDechallengeImproved).toBeNull();

    // 7. 무관한 본문 삽입 시 불변
    const base = makePairCase('1/2 11:00 합성약 가 투여 중단 후\n1/3 12:00 발진 호전.');
    const noisy = makePairCase('병동 식단 안내: 일반식.\n1/2 11:00 합성약 가 투여 중단 후\n1/3 12:00 발진 호전.\n보호자 상담 완료.');
    expect(deriveClinicalFacts(base)?.dechallengeImproved).toBe(deriveClinicalFacts(noisy)?.dechallengeImproved);
    expect(deriveClinicalFacts(base)?.discontinuationImproved).toBe(deriveClinicalFacts(noisy)?.discontinuationImproved);

    // 8. 용량감소 단독 약물에 대한 사용자 확인 답변은 N3(discontinuationImproved)에 승격하지 않고 K2·N8에만 반영
    const reducedCase = makePairCase('감량 경과 기록', '용량감소', '알 수 없음');
    const q: EditQuestionItem = {
      id: 'q_red', question: '감량 후 호전?', slot: 'dechallenge', status: 'answered',
      targetDrug: '합성약 가', targetAdr: '발진', selectedOption: '예',
      answerValue: { kind: 'dechallenge', value: 'yes' },
      options: [{ label: '예', value: '예', structuredValue: { kind: 'dechallenge', value: 'yes' } }],
    } as EditQuestionItem;
    reducedCase.editQuestionItems = [q];
    const bundle = deriveCaseFactsWithSources(reducedCase)!;
    expect(bundle.authoritativeFacts.dechallengeImproved).toBe(true);
    expect(bundle.authoritativeFacts.discontinuationImproved).toBeNull();
    expect(bundle.authoritativeFacts.doseDependent).toBe(true);

    // 9. applyFactAnswerOverrides의 doseReducedOnly 직접 검증 (신규 채널로 전환 전 현재 동작 확인)
    expect(applyFactAnswerOverrides(
      { dechallengeImproved: null, discontinuationImproved: null, doseDependent: null, rechallengeRecurred: null, nonDrugExplain: null, concomCanExplain: null },
      { ...NO_ANSWER_OVERRIDES, dechallenge: 'yes', discontinuation: 'none', doseReduction: 'yes' },
    )).toMatchObject({ dechallengeImproved: true, discontinuationImproved: null, doseDependent: true });
  });

  test('P0-2: 유사 약명(새론 vs 새론플러스, 함량 차이)과 개행·빈줄·중간 행 삭제 경계', () => {
    // 1. 새론 vs 새론플러스
    const saeron: AdrCase = {
      ...makePairCase('새론플러스 중단 후 발진 호전.', '투여중지', '알 수 없음'),
      suspectRows: [
        { ...makePairCase('').suspectRows[0], drug: '새론' },
        { ...makePairCase('').suspectRows[0], drug: '새론플러스' },
      ],
    };
    expect(deriveClinicalFactsForPair(saeron, saeron.adrRows[0], saeron.suspectRows[0]).dechallengeImproved).toBeNull();
    expect(deriveClinicalFactsForPair(saeron, saeron.adrRows[0], saeron.suspectRows[0]).discontinuationImproved).toBeNull();
    expect(deriveClinicalFactsForPair(saeron, saeron.adrRows[0], saeron.suspectRows[1]).dechallengeImproved).toBe(true);
    expect(deriveClinicalFactsForPair(saeron, saeron.adrRows[0], saeron.suspectRows[1]).discontinuationImproved).toBe(true);

    // 2. 함량 차이: 새론 10mg vs 새론 20mg
    const strengthCase: AdrCase = {
      ...makePairCase('새론 20mg 중단 후 발진 호전.', '투여중지', '알 수 없음'),
      suspectRows: [
        { ...makePairCase('').suspectRows[0], drug: '새론 10mg' },
        { ...makePairCase('').suspectRows[0], drug: '새론 20mg' },
      ],
    };
    expect(deriveClinicalFactsForPair(strengthCase, strengthCase.adrRows[0], strengthCase.suspectRows[0]).dechallengeImproved).toBeNull();
    expect(deriveClinicalFactsForPair(strengthCase, strengthCase.adrRows[0], strengthCase.suspectRows[1]).dechallengeImproved).toBe(true);

    // 함량 없는 '새론 중단 후 발진 호전'은 어느 함량인지 모호하므로 양쪽 보류
    const ambigStrength: AdrCase = {
      ...makePairCase('새론 중단 후 발진 호전.', '투여중지', '알 수 없음'),
      suspectRows: strengthCase.suspectRows,
    };
    expect(deriveClinicalFactsForPair(ambigStrength, ambigStrength.adrRows[0], ambigStrength.suspectRows[0]).dechallengeImproved).toBeNull();
    expect(deriveClinicalFactsForPair(ambigStrength, ambigStrength.adrRows[0], ambigStrength.suspectRows[1]).dechallengeImproved).toBeNull();

    // 3. '중단 후 발진 호전' 개행 위치 이동 & CRLF
    for (const variant of [
      '중단\n후 발진 호전',
      '중단\r\n후 발진 호전',
      '중단 후\n발진 호전',
      '중단 후\r\n발진 호전',
      '중단 후 발진\n호전',
      '중단 후 발진\r\n호전',
    ]) {
      expect(deriveDechallengeImproved(true, '알 수 없음', variant, '발진'), variant).toBe(true);
    }

    // 4. 공백만 있는 빈 줄 및 마침표 경계는 합치지 않음
    for (const blocked of [
      '중단 후\n   \n발진 호전',
      '중단 후\r\n \t \r\n발진 호전',
      '중단.\n발진 호전',
      '중단 후.\n발진 호전',
    ]) {
      expect(deriveDechallengeImproved(true, '알 수 없음', blocked, '발진'), blocked).toBeNull();
    }

    // 5. 다른 약 행이 사이에 끼어 있을 때 selectPairScopedDetail이 중간을 지우고 앞뒤를 붙이지 않음
    const sandwiched: AdrCase = {
      ...makePairCase('새론 중단 후\n새론플러스 유지\n발진 호전', '투여중지', '알 수 없음'),
      suspectRows: saeron.suspectRows,
    };
    expect(deriveClinicalFactsForPair(sandwiched, sandwiched.adrRows[0], sandwiched.suspectRows[0]).dechallengeImproved).toBeNull();
  });
});

test('단일 개행의 부정과 서로 다른 처치 경과를 구별한다', () => {
  const read = (text: string) => deriveDechallengeEvidence(true, '알 수 없음', text, '발진');
  const stop = '중단 후 발진 호전 없음.';
  expect.soft(read('중단 후\n발진 호전\n없음.')).toEqual(read(stop));
  expect.soft(read(stop + ' 감량 후 발진 호전.')).toMatchObject({
    discontinuationImproved: false, doseReductionImproved: true, anyDechallengeImproved: null,
  });
  expect.soft(read(stop + ' 발진 호전.').discontinuationImproved).toBeNull();
  expect.soft(read('감량 후 발진 호전. 감량 후 발진 호전 없음. ' + stop).anyDechallengeImproved).toBeNull();
});
