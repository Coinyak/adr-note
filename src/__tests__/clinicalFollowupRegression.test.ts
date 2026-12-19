import { describe, expect, test } from 'vitest';
import { createBlankCase, DEFAULT_REPORT_CONFIG } from '../data/seedCases';
import type { AdrCase, AdrRow, PairEval, SuspectRow } from '../types/adr';
import {
  buildPairEvalsForCase,
  findPairEvalForAdrRow,
  replaceAiPairEvals,
} from '../workspace/pairEvaluation';
import {
  hasObjectiveSevereEvidenceForTerm,
  reconcileAdrSeverity,
} from '../domain/evalChecklist';
import { inferObjectiveCtcaeFromCase } from '../domain/severityInference';
import { reconcileOpinionCausality } from '../domain/evalChecklistOpinion';
import { verifyNumericFormulationGuard } from '../domain/verification/numericGuard';
import { buildReportSystemPrompt } from '../utils/chatPrompt';
import { buildStepAPrompt, formatSpanBlock } from '../utils/promptStages';
import { indexEmrLocal } from '../domain/emrIndex/index';
import { applyCaseCausalityFromFacts } from '../workspace/caseCausality';

const adrRow = (over: Partial<AdrRow> = {}): AdrRow => ({
  term: '발진', meddra: '', startDate: '', endDate: '', timeNote: '',
  outcome: '회복됨', sae: '비중대', action: '', ...over,
});

const suspectRow = (over: Partial<SuspectRow> = {}): SuspectRow => ({
  drug: '노바스크정5밀리그람', kpicQuery: '', dose: '', doseNote: '', freq: '', interval: '',
  startDate: '2026-02-01', endDate: '', indication: '', meddraCode: '', action: '',
  rechallenge: '모름', lot: '', ...over,
});

const makeCase = (over: Partial<AdrCase> = {}): AdrCase => ({
  ...createBlankCase(),
  id: 'followup_synth',
  isBlank: false,
  rawEmr: '',
  detail: '',
  editQuestionItems: [],
  suspectRows: [
    suspectRow({ drug: '노바스크정5밀리그람' }),
    suspectRow({ drug: '무코스타정' }),
  ],
  adrRows: [adrRow()],
  ...over,
});

describe('같은 약·증상의 반복 회차를 순서와 무관하게 보존한다', () => {
  const episodeRows = () => [
    adrRow({ term: '발진', startDate: '2026-02-02', outcome: '회복됨' }),
    adrRow({ term: '발진', startDate: '2026-03-12', outcome: '회복중' }),
  ];
  const prev = (drug: string, outcome: string, startDate: string, id: string): PairEval => ({
    id, term: '발진', drug, who: 'Possible', kor: '4점', naranjo: '3점', ctcae: 'G1',
    sae: '비중대', outcome, adrStartDate: startDate,
  });

  test('같은 약·같은 증상이 다른 날 발생하고 결과가 다르면 두 회차를 모두 남긴다', async () => {
    const rows = episodeRows();
    const previous = [
      prev('노바스크정5밀리그람', '회복됨', '2026-02-02', 'p1'),
      prev('노바스크정5밀리그람', '회복중', '2026-03-12', 'p2'),
    ];
    const pairs = await buildPairEvalsForCase(makeCase({ adrRows: rows }), 'clinical', previous);
    expect(pairs.map((pair) => [pair.drug, pair.term, pair.outcome, pair.adrStartDate])).toEqual([
      ['노바스크정5밀리그람', '발진', '회복됨', '2026-02-02'],
      ['노바스크정5밀리그람', '발진', '회복중', '2026-03-12'],
    ]);

    const reversed = await buildPairEvalsForCase(
      makeCase({ adrRows: [...rows].reverse() }),
      'clinical',
      [previous[1], previous[0]],
    );
    expect(reversed.map((pair) => [pair.outcome, pair.adrStartDate])).toEqual([
      ['회복중', '2026-03-12'],
      ['회복됨', '2026-02-02'],
    ]);
  });

  test('회차 구분 정보가 없는 이전 쌍도 행 순서로 추측하지 않고 두 회차를 모두 유지한다', async () => {
    const bare = (id: string): PairEval => ({
      id, term: '발진', drug: '노바스크정5밀리그람', who: '미평가', kor: '미평가', naranjo: '미평가', ctcae: '미평가',
      sae: '', outcome: '',
    });
    const pairs = await buildPairEvalsForCase(
      makeCase({ adrRows: episodeRows() }),
      'clinical',
      [bare('b1'), bare('b2')],
    );
    expect(pairs.map((pair) => pair.outcome)).toEqual(['회복됨', '회복중']);
    expect(pairs.every((pair) => pair.drug === '노바스크정5밀리그람')).toBe(true);
  });

  test('같은 결과의 이전 쌍이 여러 회차에 걸려 있어도 잠금과 명시 연결을 잃지 않는다', async () => {
    const rows = [
      adrRow({ term: '발진', startDate: '2026-02-02', outcome: '회복됨' }),
      adrRow({ term: '발진', startDate: '2026-03-12', outcome: '회복됨' }),
    ];
    const lockedPair: PairEval = {
      id: 'legacy', term: '발진', drug: '라온정', who: 'Probable (상당히 확실함)',
      kor: '7점 (Probable)', naranjo: '5점 (Probable)', ctcae: 'G2', sae: '비중대', outcome: '회복됨',
      korItems: [{ label: '4. 병용약물', state: 'no', score: -3, note: '사용자 잠금', locked: true }],
    };
    const pairs = await buildPairEvalsForCase(
      makeCase({ adrRows: rows, suspectRows: [suspectRow({ drug: '라온정' })] }),
      'clinical',
      [lockedPair],
    );
    expect(pairs).toHaveLength(2);
    expect(pairs.every((pair) => pair.drug === '라온정')).toBe(true);
    expect(pairs.every((pair) => pair.who === 'Probable (상당히 확실함)')).toBe(true);
    expect(pairs.every((pair) => pair.korItems?.some((item) => item.locked))).toBe(true);
  });

  test('AI 새 회차 응답은 다른 회차의 날짜·잠금을 물려받지 않고, 합쳐진 응답은 이전 회차별 잠금을 보존한다', async () => {
    const oldPair: PairEval = {
      id: 'old1', term: '발진', drug: '합성약 A', who: 'Possible (가능함)',
      kor: '4점 (Possible)', naranjo: '3점 (Possible)', ctcae: 'G1', sae: '비중대',
      outcome: '회복됨', adrStartDate: '2026-02-02',
      korItems: [{ label: '4. 병용약물', state: 'no', score: -3, note: 'old locked', locked: true }],
    };
    const crossEpisode = replaceAiPairEvals([{
      term: '발진', drug: '합성약 A', who: 'Probable (상당히 확실함)',
      kor: '7점 (Probable)', naranjo: '5점 (Probable)', ctcae: 'G2', sae: '비중대', outcome: '회복중',
    }], [oldPair]);
    expect(crossEpisode).toHaveLength(1);
    expect(crossEpisode[0].adrStartDate).toBeUndefined();
    expect(crossEpisode[0].korItems?.some((item) => item.locked)).toBeFalsy();

    const secondOld: PairEval = {
      ...oldPair,
      id: 'old2', adrStartDate: '2026-03-12',
      korItems: [{ label: '4. 병용약물', state: 'no', score: -3, note: 'second locked', locked: true }],
    };
    const merged = replaceAiPairEvals([{
      term: '발진', drug: '합성약 A', who: 'Probable (상당히 확실함)',
      kor: '7점 (Probable)', naranjo: '5점 (Probable)', ctcae: 'G2', sae: '비중대', outcome: '회복됨',
    }], [{ ...oldPair, outcome: '회복됨' }, { ...secondOld, outcome: '회복됨' }]);
    expect(merged.map((pair) => pair.adrStartDate)).toEqual(['2026-02-02', '2026-03-12']);
    expect(merged.every((pair) => pair.korItems?.some((item) => item.locked))).toBe(true);

    const sameDateRows = [
      adrRow({ term: '발진', startDate: '2026-02-02', outcome: '회복됨' }),
      adrRow({ term: '발진', startDate: '2026-02-02', outcome: '회복중' }),
    ];
    const sameDatePairs = [
      { ...oldPair, outcome: '회복됨' },
      { ...secondOld, adrStartDate: '2026-02-02', outcome: '회복중' },
    ];
    const built = await buildPairEvalsForCase(
      makeCase({ adrRows: sameDateRows, suspectRows: [suspectRow({ drug: '합성약 A' })] }),
      'clinical',
      sameDatePairs,
    );
    expect(findPairEvalForAdrRow(sameDateRows[1], built)?.outcome).toBe('회복중');
  });

  test('정확히 같은 회차·약·증상의 중복만 하나로 합치고 표 행은 해당 회차 평가를 고른다', async () => {
    const duplicateRows = [
      adrRow({ term: '발진', startDate: '2026-02-02', outcome: '회복됨' }),
      adrRow({ term: '발진', startDate: '2026-02-02', outcome: '회복됨' }),
    ];
    const pairs = await buildPairEvalsForCase(
      makeCase({ adrRows: duplicateRows, suspectRows: [suspectRow()] }),
      'clinical',
    );
    expect(pairs).toHaveLength(1);
    expect(pairs[0].adrStartDate).toBe('2026-02-02');

    const replaced = replaceAiPairEvals([
      { term: '발진', drug: '노바스크정5밀리그람', who: 'Possible', kor: '4점', naranjo: '3점', ctcae: 'G1', sae: '비중대', outcome: '회복됨' },
      { term: '발진', drug: '노바스크정5밀리그람', who: 'Possible', kor: '4점', naranjo: '3점', ctcae: 'G1', sae: '비중대', outcome: '회복됨' },
      { term: '발진', drug: '노바스크정5밀리그람', who: 'Probable', kor: '6점', naranjo: '5점', ctcae: 'G2', sae: '비중대', outcome: '회복중' },
    ]);
    expect(replaced.map((pair) => pair.outcome)).toEqual(['회복됨', '회복중']);

    const selected = pairs.length === 1 ? pairs : [];
    if (selected.length === 0) throw new Error('pair expected');
    const rowsWithDates = episodeRows();
    const episodePairs = await buildPairEvalsForCase(makeCase({ adrRows: rowsWithDates }), 'clinical', [
      prev('노바스크정5밀리그람', '회복됨', '2026-02-02', 'e1'),
      prev('노바스크정5밀리그람', '회복중', '2026-03-12', 'e2'),
    ]);
    expect(findPairEvalForAdrRow(rowsWithDates[1], episodePairs)?.outcome).toBe('회복중');
    expect(findPairEvalForAdrRow(rowsWithDates[0], episodePairs)?.outcome).toBe('회복됨');
  });
});

describe('R15 입원 사유·선행 입원·계획과 실제 시행을 구분한다', () => {
  test('다른 질환·선행 입원·과거력은 대상 이상반응의 중대성 근거로 쓰지 않는다', () => {
    const notLinked = [
      '라온정 복용 후 가려움 발생. 폐렴으로 입원 중 가려움이 발생하였다.',
      '라온정 복용 후 가려움 발생. 선행 입원 중 가려움이 발생하였다.',
      '라온정 복용 후 가려움 발생. 이전 입원은 가려움과 무관했다.',
      '라온정 복용 후 가려움 발생. 과거 가려움으로 입원한 적이 있다.',
      '라온정 복용 후 가려움 발생. 입원 치료를 권고하였으나 환자가 거부하였다.',
      '라온정 복용 후 가려움 발생. 어머니가 가려움으로 입원한 병력이 있다.',
      '라온정 복용 후 가려움 발생. 가족력상 아버지가 폐렴으로 입원하셨다.',
      '라온정 복용 후 가려움이 발생하여 폐렴으로 입원하였다.',
      '라온정 복용 후 가려움이 있었고 폐렴으로 입원 중이다.',
      '라온정 복용 후 가려움이 경미했으나 폐렴으로 입원 중이다.',
      '라온정 복용 후 가려움 발생. 폐렴이 있어 입원하여 치료 중 가려움이 발생하였다.',
      '라온정 복용 후 가려움 발생. 가려움으로 입원 치료를 시행 예정이다.',
      '라온정 복용 후 가려움 발생. 가려움으로 입원 치료를 받을 예정이다.',
      '라온정 복용 후 rash occurred and the patient was not admitted.',
      '라온정 복용 후 rash occurred and the patient was admitted for pneumonia.',
    ];
    for (const detail of notLinked) {
      expect(hasObjectiveSevereEvidenceForTerm(detail, '가려움', 1), detail).toBe(false);
      expect(reconcileAdrSeverity(makeCase({ detail, adrRows: [adrRow({ term: '가려움' })] })).adrRows[0].sae, detail).toBe('비중대');
    }
  });

  test('이상반응과 연결된 실제 입원과 입원 연장은 인정한다', async () => {
    const linked = [
      '라온정 복용 후 가려움 발생. 가려움 치료를 위해 입원함.',
      '라온정 복용 후 가려움 발생. 가려움으로 입원 중이다.',
      '라온정 복용 후 가려움 발생. 가려움으로 입원 치료 후 퇴원하였다.',
      '라온정 복용 후 가려움 발생. 입원 중 가려움이 발생하여 입원 기간이 3일 연장되었다.',
    ];
    for (const detail of linked) {
      expect(hasObjectiveSevereEvidenceForTerm(detail, '가려움', 1), detail).toBe(true);
      const reconciled = reconcileAdrSeverity(makeCase({ detail, adrRows: [adrRow({ term: '가려움' })] }));
      expect(reconciled.adrRows[0].sae, detail).toBe('중대 (입원/연장)');
    }
    expect(hasObjectiveSevereEvidenceForTerm('라온정 복용 후 가려움 발생. 가려움으로 예정대로 입원하였다.', '가려움', 1)).toBe(true);
    expect(hasObjectiveSevereEvidenceForTerm(
      '라온정 복용 후 가려움 발생. 이전 입원은 폐렴이었으나 이번에는 가려움으로 입원하였다.',
      '가려움', 1,
    )).toBe(true);
    expect(hasObjectiveSevereEvidenceForTerm(
      '라온정 복용 후 가려움 발생. 이전 입원은 폐렴이었고 이번에는 가려움으로 입원하였다.',
      '가려움', 1,
    )).toBe(true);
    expect(hasObjectiveSevereEvidenceForTerm(
      '라온정 복용 후 가려움 발생. 입원 전날 가려움이 악화되어 입원하였다.',
      '가려움', 1,
    )).toBe(true);
    expect(hasObjectiveSevereEvidenceForTerm(
      '라온정 복용 후 가려움 발생. 가려움이 발생하여 입원 중이다.',
      '가려움', 1,
    )).toBe(true);
    expect(hasObjectiveSevereEvidenceForTerm(
      '라온정 복용 후 가려움 발생. 가려움으로 인한 입원 중이다.',
      '가려움', 1,
    )).toBe(true);
    const actual = await applyCaseCausalityFromFacts(
      makeCase({ detail: '라온정 복용 후 가려움 발생. 가려움 치료를 위해 입원함.', adrRows: [adrRow({ term: '가려움' })] }),
      'clinical',
      DEFAULT_REPORT_CONFIG,
      undefined,
      { recomputePairs: true },
    );
    expect(actual.adrRows[0].sae).toBe('중대 (입원/연장)');
    expect(actual.evalSummary.pairEvals?.[0].sae).toBe('중대 (입원/연장)');
  });

  test('배제되지 않았다는 표현을 배제로 오인하지 않고 실제 처치·입원을 인정한다', () => {
    const detail = '라온정 복용 후 무과립구증은 배제되지 않아 입원하였다.';
    expect(hasObjectiveSevereEvidenceForTerm(detail, '무과립구증', 1)).toBe(true);
    expect(reconcileAdrSeverity(makeCase({
      detail,
      adrRows: [adrRow({ term: '무과립구증', outcome: '회복됨' })],
    })).adrRows[0].sae).toBe('중대 (의학적으로 중요)');

    const gcsfDetail = '라온정 복용 후 호중구 감소로 G-CSF 투여를 권고하였다.';
    expect(hasObjectiveSevereEvidenceForTerm(gcsfDetail, '호중구감소증', 1)).toBe(false);
    expect(hasObjectiveSevereEvidenceForTerm(
      '라온정 복용 후 호중구 감소로 G-CSF 투여를 권고하였고 실제 투여하였다.',
      '호중구감소증',
      1,
    )).toBe(true);
    for (const missed of [
      '라온정 복용 후 호중구 감소로 G-CSF 미투여하였다.',
      '라온정 복용 후 호중구 감소로 G-CSF 투여하지 않음.',
      '라온정 복용 후 호중구 감소로 G-CSF 투여 여부를 논의 중이다.',
      '라온정 복용 후 호중구 감소로 G-CSF 투여를 시작하지 않았다.',
    ]) {
      expect(hasObjectiveSevereEvidenceForTerm(missed, '호중구감소증', 1), missed).toBe(false);
    }
    expect(hasObjectiveSevereEvidenceForTerm(
      '라온정 복용 후 호중구 감소로 예정대로 G-CSF 투여하였다.',
      '호중구감소증',
      1,
    )).toBe(true);
    const pneumonia = makeCase({
      detail: '라온정 복용 후 가려움 발생. 폐렴으로 입원 중 가려움이 발생하였다.',
      adrRows: [adrRow({ term: '가려움' })],
    });
    expect(inferObjectiveCtcaeFromCase(pneumonia)).toBeNull();
    expect(inferObjectiveCtcaeFromCase(makeCase({
      detail: '라온정 복용 후 호중구감소증으로 역격리 시행.',
      adrRows: [adrRow({ term: '호중구감소증' })],
    }))?.grade).toBe(3);
    expect(inferObjectiveCtcaeFromCase(makeCase({
      detail: '라온정 복용 후 가려움 발생.\n입원 치료 후 호전.',
      adrRows: [adrRow({ term: '가려움' })],
    }))?.grade).toBe(3);
    expect(inferObjectiveCtcaeFromCase(makeCase({
      detail: '라온정 복용 후 이상반응으로 입원하였다.',
      adrRows: [adrRow({ term: '발진' }), adrRow({ term: '두통' })],
    }))?.grade).toBe(3);
  });
});

describe('R24 타인 의견·조건문·이력 문맥을 보존하고 최종 판정만 동기화한다', () => {
  const base = createBlankCase();
  const summary = {
    ...base.evalSummary,
    who: 'Probable (상당히 확실함)',
    kor: '7점 (Probable)',
    naranjo: '5점 (Probable)',
    pairEvals: [{
      id: 'p1', term: '발진', drug: '합성약 A', who: 'Probable (상당히 확실함)',
      kor: '7점 (Probable)', naranjo: '5점 (Probable)', ctcae: 'G1', sae: '비중대', outcome: '회복됨',
    }],
  };
  const sync = (opinion: string) => reconcileOpinionCausality(opinion, summary, { apply: true }).opinion;

  test('다른 의료인의 평가와 초기 보고서 기록은 덮어쓰지 않는다', () => {
    expect(sync('담당의는 WHO-UMC Possible로 평가하였다. 최종적으로 WHO-UMC Probable로 판단한다.'))
      .toBe('담당의는 WHO-UMC Possible로 평가하였다. 최종적으로 WHO-UMC Probable로 판단한다.');
    expect(sync('협진 의사는 WHO-UMC Possible로 보았다. 최종 판정은 WHO-UMC Probable이다.'))
      .toBe('협진 의사는 WHO-UMC Possible로 보았다. 최종 판정은 WHO-UMC Probable이다.');
    expect(sync('이전 보고서에는 Possible로 기재되어 있었다. 현재 WHO-UMC Possible로 평가한다.'))
      .toBe('이전 보고서에는 Possible로 기재되어 있었다. 현재 WHO-UMC Probable로 평가한다.');
    expect(sync('원보고자 의견: Possible. 최종 WHO-UMC Probable.'))
      .toBe('원보고자 의견: Possible. 최종 WHO-UMC Probable.');
  });

  test('가정·양보 절의 등급은 보존하고 현재 최종 판정만 동기화한다', () => {
    expect(sync('만약 재투여 시 재발한다면 WHO-UMC Certain으로 평가한다. 현재는 WHO-UMC Possible로 평가한다.'))
      .toBe('만약 재투여 시 재발한다면 WHO-UMC Certain으로 평가한다. 현재는 WHO-UMC Probable로 평가한다.');
    expect(sync('WHO-UMC Possible로 평가할 수는 있으나, 최종적으로 WHO-UMC Probable로 평가한다.'))
      .toBe('WHO-UMC Possible로 평가할 수는 있으나, 최종적으로 WHO-UMC Probable로 평가한다.');
  });

  test('평가와 무관한 부정 문장 때문에 현재 등급 동기화를 막지 않는다', () => {
    expect(sync('재투여하지 않아 WHO-UMC Possible로 평가한다.'))
      .toBe('재투여하지 않아 WHO-UMC Probable로 평가한다.');
    expect(sync('증상이 호전되지 않았으나 WHO-UMC Possible로 평가한다.'))
      .toBe('증상이 호전되지 않았으나 WHO-UMC Probable로 평가한다.');
  });

  test('연결어·숫자 쉼표·며칠 같은 단어 경계에서 보호와 동기화를 잃지 않는다', () => {
    expect(sync('담당의는 WHO-UMC Possible로 평가했고 최종적으로 WHO-UMC Possible로 판단한다.'))
      .toBe('담당의는 WHO-UMC Possible로 평가했고 최종적으로 WHO-UMC Probable로 판단한다.');
    expect(sync('원보고자는 WHO-UMC Possible로 평가했고 최종적으로 WHO-UMC Possible로 판단한다.'))
      .toBe('원보고자는 WHO-UMC Possible로 평가했고 최종적으로 WHO-UMC Probable로 판단한다.');
    expect(sync('초기 평가에서 WHO-UMC Possible로 보았고 최종적으로 WHO-UMC Possible로 판단한다.'))
      .toBe('초기 평가에서 WHO-UMC Possible로 보았고 최종적으로 WHO-UMC Probable로 판단한다.');
    expect(sync('원보고자는 CK 1,200 U/L 확인 후 WHO-UMC Possible로 평가하였다. 최종적으로 WHO-UMC Probable로 판단한다.'))
      .toBe('원보고자는 CK 1,200 U/L 확인 후 WHO-UMC Possible로 평가하였다. 최종적으로 WHO-UMC Probable로 판단한다.');
    expect(sync('원보고자는 CK 1.5배 상승 확인 후 WHO-UMC Possible로 평가하였다. 최종적으로 WHO-UMC Probable로 판단한다.'))
      .toBe('원보고자는 CK 1.5배 상승 확인 후 WHO-UMC Possible로 평가하였다. 최종적으로 WHO-UMC Probable로 판단한다.');
    expect(sync('원보고자는 며칠간 관찰 후 WHO-UMC Possible로 평가하였다. 최종적으로 WHO-UMC Probable로 판단한다.'))
      .toBe('원보고자는 며칠간 관찰 후 WHO-UMC Possible로 평가하였다. 최종적으로 WHO-UMC Probable로 판단한다.');
    expect(sync('피부과 전문의는 WHO-UMC Possible로 평가하였다. 최종적으로 WHO-UMC Probable로 판단한다.'))
      .toBe('피부과 전문의는 WHO-UMC Possible로 평가하였다. 최종적으로 WHO-UMC Probable로 판단한다.');
    expect(sync('의료진은 WHO-UMC Possible로 평가하였다. 최종적으로 WHO-UMC Probable로 판단한다.'))
      .toBe('의료진은 WHO-UMC Possible로 평가하였다. 최종적으로 WHO-UMC Probable로 판단한다.');
    expect(sync('피부과에서는 WHO-UMC Possible로 보았다. 최종 판정은 WHO-UMC Probable이다.'))
      .toBe('피부과에서는 WHO-UMC Possible로 보았다. 최종 판정은 WHO-UMC Probable이다.');
    expect(sync('재투여 시 증상이 재발하면 WHO-UMC Certain으로 평가한다. 현재는 WHO-UMC Possible로 평가한다.'))
      .toBe('재투여 시 증상이 재발하면 WHO-UMC Certain으로 평가한다. 현재는 WHO-UMC Probable로 평가한다.');
    expect(sync('WHO-UMC Possible로 볼 수 있다. 최종적으로 WHO-UMC Probable로 판단한다.'))
      .toBe('WHO-UMC Possible로 볼 수 있다. 최종적으로 WHO-UMC Probable로 판단한다.');
    expect(sync('보고서에는 WHO-UMC Possible로 기재되어 있었다. 현재 WHO-UMC Possible로 평가한다.'))
      .toBe('보고서에는 WHO-UMC Possible로 기재되어 있었다. 현재 WHO-UMC Probable로 평가한다.');
    expect(sync('기존 평가에서는 WHO-UMC Possible이었다. 현재 WHO-UMC Possible로 평가한다.'))
      .toBe('기존 평가에서는 WHO-UMC Possible이었다. 현재 WHO-UMC Probable로 평가한다.');
  });
});

describe('V3 날짜 표기와 날짜-검사값 연결을 검증한다', () => {
  test('원문에 없는 월·일 표기와 날짜-수치 오결속을 차단한다', () => {
    const bare = verifyNumericFormulationGuard({
      rawText: '3월 1일 CK 420 U/L 측정. 발진은 2월 28일 발생.',
      opinion: '3월 2일 CK 420 U/L 측정.',
    });
    expect(bare.violations.some((item) => item.message.includes('3월 2일'))).toBe(true);

    const validBare = verifyNumericFormulationGuard({
      rawText: '3월 1일 CK 420 U/L 측정. 발진은 2월 28일 발생.',
      opinion: '2월 28일 발진 후 3월 1일 CK 420 U/L 확인.',
    });
    expect(validBare.violations).toHaveLength(0);

    const mismatch = verifyNumericFormulationGuard({
      rawText: '2026-03-01 CK 420 U/L. 2026-03-03 CK 1200 U/L.',
      opinion: '2026-03-03 CK 420 U/L로 상승하였다.',
    });
    expect(mismatch.violations.some((item) => item.message.includes('날짜(2026-03-03)'))).toBe(true);

    const matched = verifyNumericFormulationGuard({
      rawText: '2026-03-01 CK 420 U/L. 2026-03-03 CK 1200 U/L.',
      opinion: '2026-03-01 CK 420, 2026-03-03 CK 1200 확인.',
    });
    expect(matched.violations).toHaveLength(0);

    const separateLines = verifyNumericFormulationGuard({
      rawText: '검사일 2026-03-01\nCK 420',
      opinion: '2026-03-01 CK 420 확인.',
    });
    expect(separateLines.violations).toHaveLength(0);

    const commaPanel = verifyNumericFormulationGuard({
      rawText: '2026-03-01 AST 30, ALT 50. 2026-03-03 AST 80, ALT 90.',
      opinion: '2026-03-01 AST 30, ALT 50, 2026-03-03 AST 80, ALT 90 확인.',
    });
    expect(commaPanel.violations).toHaveLength(0);

    const tableSwap = verifyNumericFormulationGuard({
      rawText: '검사일 2026-03-01\nCK 420 U/L\n검사일 2026-03-03\nCK 1200 U/L',
      opinion: '2026-03-03 CK 420 U/L로 상승하였다.',
    });
    expect(tableSwap.violations.some((item) => item.message.includes('날짜(2026-03-03)'))).toBe(true);

    for (const [rawText, opinion, expected] of [
      ['2026년 4월 1일 내원. 4/2 발진 발생.', '4월 2일 발진 확인.', false],
      ['4/2 발진 발생.', '4월 2일 발진 확인.', false],
      ['3월 1일 발진. 3월 3일 CK 420 U/L.', '3월 1일 CK 420 U/L 측정.', true],
      ['3월 1일 발진. 3월 3일 CK 420 U/L.', '3월 3일 CK 420 U/L 측정.', false],
      ['2025-12-30 CK 1200 U/L. 2026-01-02 CK 420 U/L.', '1월 2일 CK 1200 U/L로 확인.', true],
      ['2026년 2월 1일 내원. 3/1 CK 420 U/L 측정.', '3월 1일 CK 420 U/L 확인.', false],
      ['2026년 2월 1일 내원. 2/28 CK 420 U/L. 3/1 CK 1200 U/L.', '2026-03-01 CK 420 U/L 확인.', true],
      ['2026-03-01T10:00 CK 420 U/L 측정.', '2026-03-01 CK 420 U/L 확인.', false],
    ] as const) {
      const result = verifyNumericFormulationGuard({ rawText, opinion });
      expect(result.violations.length > 0, `${rawText} / ${opinion}`).toBe(expected);
    }
  });
});

describe('복합 기록 프롬프트가 접수일과 회차를 구분한다', () => {
  test('리뷰·장문 Step A 프롬프트에 접수일·동시노출·재발 구분과 쌍 복제 금지가 있다', () => {
    const curCase = makeCase({ detail: '3월 1일 접수. 2월 28일 두 약 복용 후 발진 발생. 3월 2일 같은 발진 재발.' });
    const reportPrompt = buildReportSystemPrompt({
      history: '',
      scope: 'review',
      reportConfig: DEFAULT_REPORT_CONFIG,
      userRefs: [],
      pathBCases: [],
      curCase,
    });
    expect(reportPrompt).toContain('접수일·보고일은 발현일이 아니다');
    expect(reportPrompt).toContain('두 약을 함께 노출했다는 사실만으로 상호작용이나 두 약 모두의 원인을 확정하지 않는다');

    const doc = indexEmrLocal(curCase.detail, 'followup_prompt', { referenceDate: '2026-03-03' });
    const stepA = buildStepAPrompt({
      spans: doc.spans,
      annotations: doc.annotations,
    });
    expect(stepA).toContain('접수일·보고일을 발현일로 자동 입력하지 않는다');
    expect(stepA).toContain('모든 조합에 같은 관련성을 복제하지 않는다');
    expect(formatSpanBlock(doc.spans, doc.annotations)).toContain('S0001');
  });
});
