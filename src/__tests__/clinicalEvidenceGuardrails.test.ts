import { describe, expect, test } from 'vitest';
import { createBlankCase, DEFAULT_REPORT_CONFIG } from '../data/seedCases';
import type { AdrCase, AdrRow, SuspectRow } from '../types/adr';
import {
  applyOutpatientEndDateGuardrail,
  applyRecordedDrugActionGuardrail,
  hasExplicitLastDoseDate,
} from '../utils/clinicalRowGuardrails';
import {
  deriveClinicalFactsForPair,
  deriveDechallengeImproved,
} from '../domain/temporalFacts';
import { buildReportSystemPrompt } from '../utils/chatPrompt';
import { buildStepAPrompt, splitEmrIntoChunks } from '../utils/promptStages';
import { buildTargetedRepairPrompt } from '../workspace/ai/targetedRepair';

const suspect = (over: Partial<SuspectRow> = {}): SuspectRow => ({
  drug: '합성알파정', kpicQuery: '', dose: '', doseNote: '', freq: '', interval: '',
  startDate: '', endDate: '', indication: '', meddraCode: '', action: '투여중지',
  rechallenge: '모름', lot: '', ...over,
});

const adr = (over: Partial<AdrRow> = {}): AdrRow => ({
  term: '합성두통', meddra: '', startDate: '', endDate: '', timeNote: '',
  outcome: '알 수 없음', sae: '비중대', action: '', ...over,
});

const makeCase = (over: Partial<AdrCase> = {}): AdrCase => ({
  ...createBlankCase(),
  id: 'synthetic_evidence_guard',
  isBlank: false,
  ...over,
});

describe('마지막 복용일 근거와 조치 표현 가드레일', () => {
  const head = '외래경과. 2026-05-01 합성알파정 복용 시작. 2026-05-03 합성두통 발생. ';

  test('줄바꿈·한글 날짜로 적힌 명시적 마지막 복용일을 보존한다', () => {
    const wrapped = `${head}합성알파정 마지막 복용 후 중단한 날짜는\n2026-05-07이다.`;
    const korean = `${head}합성알파정 마지막 복용 후 중단한 날짜는 2026년 5월 7일이다.`;
    expect(hasExplicitLastDoseDate(wrapped, '합성알파정', '2026-05-07')).toBe(true);
    expect(hasExplicitLastDoseDate(korean, '합성알파정', '2026-05-07')).toBe(true);
    const row = suspect({ drug: '합성알파정', endDate: '2026-05-07' });
    expect(applyOutpatientEndDateGuardrail([row], wrapped)[0].endDate).toBe('2026-05-07');
    expect(applyOutpatientEndDateGuardrail([row], korean)[0].endDate).toBe('2026-05-07');
  });

  test('다른 연도·다른 약·조건부 계획의 날짜를 같은 약의 종료일 근거로 쓰지 않는다', () => {
    const wrongYear = `${head}합성알파정 마지막 복용 후 중단한 날짜는 2025-05-07이다.`;
    const otherDrug = `${head}2026-05-07 합성베타정 투여중지.`;
    const mixedClause = `${head}2026-05-07 합성알파정은 유지하고 합성베타정은 중단하였다.`;
    const conditional = `${head}2026-05-07 합성두통이 발생하면 합성알파정 중단.`;
    expect(hasExplicitLastDoseDate(wrongYear, '합성알파정', '2026-05-07')).toBe(false);
    expect(hasExplicitLastDoseDate(otherDrug, '합성알파정', '2026-05-07')).toBe(false);
    expect(hasExplicitLastDoseDate(mixedClause, '합성알파정', '2026-05-07')).toBe(false);
    expect(hasExplicitLastDoseDate(conditional, '합성알파정', '2026-05-07')).toBe(false);
    const cleared = applyOutpatientEndDateGuardrail(
      [suspect({ drug: '합성알파정', endDate: '2026-05-07' })],
      wrongYear,
    );
    expect(cleared[0].endDate).toBe('');
  });

  test('대상 약물에 결속된 멈춤 표현은 투여중지로 인정하고 일시 정지는 영구 중단으로 보지 않는다', () => {
    const stopped = applyRecordedDrugActionGuardrail(
      [{ drug: '합성에코주', action: '투여중지' }],
      '합성에코주 주입 도중 발진이 생겨 합성에코주를 멈췄다.',
    );
    expect(stopped.rows[0].action).toBe('투여중지');

    const transient = applyRecordedDrugActionGuardrail(
      [{ drug: '합성에코주', action: '투여중지' }],
      '합성에코주를 일시적으로 멈췄다가 다음 날 재개하였다.',
    );
    expect(transient.rows[0].action).toBe('');

    const otherDrug = applyRecordedDrugActionGuardrail(
      [{ drug: '합성알파정', action: '투여중지' }],
      '2026-05-07 합성베타정을 중단하였다.',
    );
    expect(otherDrug.rows[0].action).toBe('');
  });
});

describe('진술·기록 출처와 중단 후 호전 시점 귀속', () => {
  test('다른 약의 기록 부재 문장은 대상 약의 본원 기록을 무효화하지 않는다', () => {
    const c = makeCase({
      detail: '본원 투약기록 확인. 2026-05-01 합성알파정 복용 시작. 2026-05-03 합성두통 발생. 과거 합성베타정은 본원 처방 기록 없음.',
      suspectRows: [suspect({ drug: '합성알파정', startDate: '2026-05-01' })],
      adrRows: [adr({ startDate: '2026-05-03' })],
    });
    expect(deriveClinicalFactsForPair(c, c.adrRows[0], c.suspectRows[0]).temporalState).toBe('plausible_dated');
  });

  test('간호일지 시행 기록은 본원 투약 기록과 같은 근거 수준으로 보고 진술만 있는 경우는 서술로 남긴다', () => {
    const nurse = makeCase({
      detail: '환자 진술상 합성알파정 복용 후 합성두통 발생. 간호일지에 합성알파정 투약 시행 확인.',
      suspectRows: [suspect({ drug: '합성알파정', startDate: '2026-05-01' })],
      adrRows: [adr({ startDate: '2026-05-03' })],
    });
    expect(deriveClinicalFactsForPair(nurse, nurse.adrRows[0], nurse.suspectRows[0]).temporalState).toBe('plausible_dated');

    const statement = makeCase({
      detail: '환자 진술상 합성알파정 복용 후 합성두통 발생.',
      suspectRows: [suspect({ drug: '합성알파정', startDate: '2026-05-01' })],
      adrRows: [adr({ startDate: '2026-05-03' })],
    });
    expect(deriveClinicalFactsForPair(statement, statement.adrRows[0], statement.suspectRows[0]).temporalState).toBe('plausible_narrative');

    const noDates = makeCase({
      detail: '환자가 과거 타병원에서 합성알파정 복용 후 두통이 발생했다고 진술하였다. 발생 시기는 확인되지 않았으며 본원 처방 및 투약 기록은 없다.',
      suspectRows: [suspect({ drug: '합성알파정' })],
      adrRows: [adr({})],
    });
    expect(deriveClinicalFactsForPair(noDates, noDates.adrRows[0], noDates.suspectRows[0]).temporalState).toBe('missing_unverifiable');
  });

  test('회복 뒤 중단한 약에는 중단 후 호전 가점을 주지 않고 회복 전 중단한 약에만 준다', () => {
    expect(deriveDechallengeImproved(true, '회복됨', '')).toBe(true);
    const base = {
      detail: '2026-05-01 합성알파정과 합성베타정 투약 시작. 2026-05-03 합성두통 발생. 2026-05-04 합성알파정 중단. 2026-05-05 합성두통 완전 소실. 2026-05-07 재발 방지를 위해 합성베타정 중단.',
    };
    const c = makeCase({
      ...base,
      suspectRows: [
        suspect({ drug: '합성알파정', startDate: '2026-05-01', endDate: '2026-05-04' }),
        suspect({ drug: '합성베타정', startDate: '2026-05-01', endDate: '2026-05-07' }),
      ],
      adrRows: [adr({ startDate: '2026-05-03', endDate: '2026-05-05', outcome: '회복됨' })],
    });
    expect(deriveClinicalFactsForPair(c, c.adrRows[0], c.suspectRows[0]).dechallengeImproved).toBe(true);
    expect(deriveClinicalFactsForPair(c, c.adrRows[0], c.suspectRows[1]).dechallengeImproved).toBeNull();

    const after = makeCase({
      detail: '2026-05-01 합성알파정 시작. 2026-05-03 합성두통 발생. 2026-05-07 합성알파정 중단. 2026-05-09 합성두통 완전 소실.',
      suspectRows: [suspect({ drug: '합성알파정', startDate: '2026-05-01', endDate: '2026-05-07' })],
      adrRows: [adr({ startDate: '2026-05-03', endDate: '2026-05-09', outcome: '회복됨' })],
    });
    expect(deriveClinicalFactsForPair(after, after.adrRows[0], after.suspectRows[0]).dechallengeImproved).toBe(true);
  });

  test('행에 종료일이 비어 있어도 원문 서술의 중단일과 회복일을 대조한다', () => {
    const c = makeCase({
      detail: '5월 1일 합성알파정과 합성베타정 복용 시작. 5월 3일 합성두통 발생. 5월 4일 합성알파정을 중단한 다음 날 합성두통이 완전히 소실됐다. 합성베타정은 합성두통이 소실된 뒤인 5월 7일 재발 방지를 위해 중단했으므로 이번 호전을 베타정 중단 효과로 볼 수 없다.',
      suspectRows: [
        suspect({ drug: '합성알파정', startDate: '2026-05-01', endDate: '' }),
        suspect({ drug: '합성베타정', startDate: '2026-05-01', endDate: '' }),
      ],
      adrRows: [adr({ startDate: '2026-05-03', endDate: '2026-05-05', outcome: '회복됨' })],
    });
    expect(deriveClinicalFactsForPair(c, c.adrRows[0], c.suspectRows[0]).dechallengeImproved).toBe(true);
    expect(deriveClinicalFactsForPair(c, c.adrRows[0], c.suspectRows[1]).dechallengeImproved).toBeNull();
  });

  test('복합 기록 해석 지침은 특정 사례 이름 없이 사실·평가 분리와 중복·정정 원칙을 요구한다', () => {
    const review = buildReportSystemPrompt({
      history: '',
      scope: 'review',
      reportConfig: DEFAULT_REPORT_CONFIG,
      userRefs: [],
      pathBCases: [],
      curCase: createBlankCase(),
    });
    expect(review).toContain('관찰된 사실과 평가·추정을 섞지 않는다');
    expect(review).toContain('최신 한 줄 정정을 우선한다');
    expect(review).not.toMatch(/합성알파정|합성베타정|에코주/);

    const stepA = buildStepAPrompt({ spans: [], annotations: [] });
    expect(stepA).toContain('약물·증상·회차별로 구분');
    expect(stepA).toContain('복사한 반복 기록은 독립 근거로 세지 않고');
    expect(stepA).toContain('해결할 수 없는 모순이나 근거 부족을 숨기지 않는다');
  });

  test('수리 프롬프트가 긴 스팬 끝의 단서를 자르지 않고 청크 분할이 원문을 보존한다', () => {
    const longSpan = { spanId: 'S0001', rawExcerpt: `${'가'.repeat(1_500)}TAIL_CLUE` };
    const repair = buildTargetedRepairPrompt({
      stage: 'A',
      violations: [],
      rows: {},
      spans: [longSpan as unknown as NonNullable<Parameters<typeof buildTargetedRepairPrompt>[0]['spans']>[number]],
    });
    expect(repair).toContain('TAIL_CLUE');

    const raw = `${'가'.repeat(11_990)} ${'나'.repeat(50)}`;
    const chunks = splitEmrIntoChunks(raw);
    expect(chunks.map((chunk) => chunk.text).join('')).toBe(raw);
    expect(chunks[0].text.endsWith(' ')).toBe(true);
  });
});
