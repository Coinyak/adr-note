import { describe, expect, test } from 'vitest';
import { createBlankCase } from '../data/seedCases';
import { KOR_CHECKLIST_LABELS, NARANJO_CHECKLIST_LABELS } from '../domain/causalityScoring';
import { needsGradeCheck } from '../domain/gradeStatus';
import type { AdrCase, AdrRow, CausalityChecklistItem, EditQuestionItem, PairEval, SuspectRow } from '../types/adr';
import { kaersCopyWarnings } from '../workspace/kaersReportText';
import { buildPairEvalsForCase, replaceAiPairEvals } from '../workspace/pairEvaluation';
import { applyReviewResponse } from '../workspace/reviewResult';

const makeSuspect = (over: Partial<SuspectRow> = {}): SuspectRow => ({
  drug: '합성약 A', kpicQuery: '', dose: '10mg', doseNote: '', freq: '', interval: '',
  startDate: '2026-01-05', endDate: '', indication: '', meddraCode: '',
  action: '투여중지', rechallenge: '모름', lot: '', ...over,
});

const makeAdr = (over: Partial<AdrRow> = {}): AdrRow => ({
  term: '발진', meddra: '', startDate: '2026-01-07', endDate: '', timeNote: '',
  outcome: '회복됨', sae: '비중대', action: '', ...over,
});

const makeChecklist = (labels: readonly string[], scores: number[]): CausalityChecklistItem[] =>
  labels.map((label, idx) => ({
    label,
    state: scores[idx] > 0 ? 'ok' : scores[idx] < 0 ? 'no' : 'na',
    score: scores[idx] ?? 0,
    note: `AI-${idx + 1}`,
  }));

const baseKor = () => makeChecklist(KOR_CHECKLIST_LABELS, [3, 3, 0, 2, 1, 0, 0, 0]);
const baseNaranjo = () => makeChecklist(NARANJO_CHECKLIST_LABELS, [0, 2, 1, 0, 2, 0, 0, 0, 0, 0]);

const makeAiPair = (over: Partial<PairEval> = {}): PairEval => ({
  id: 'ai_1', term: '발진', drug: '합성약 A',
  who: 'Probable (상당히 확실함)', kor: '9점 (Probable)', naranjo: '5점 (Probable)',
  ctcae: 'CTCAE G1 · 비중대', sae: '비중대', outcome: '회복됨',
  korItems: baseKor(), naranjoItems: baseNaranjo(), ...over,
});

const makeCase = (over: Partial<AdrCase> = {}): AdrCase => ({
  ...createBlankCase(), id: 'synth_followup', isBlank: false,
  detail: '', rawEmr: '', suspectRows: [makeSuspect()], adrRows: [makeAdr()], ...over,
});

const answerQuestion = (
  slot: 'dechallenge' | 'alternative_cause',
  value: 'yes' | 'no' | 'disease' | 'none',
): EditQuestionItem => ({
  id: `q_${slot}_${value}`, question: `${slot}?`, slot, status: 'answered',
  targetDrug: '합성약 A', targetAdr: '발진', selectedOption: value,
  answerValue: { kind: slot, value } as EditQuestionItem['answerValue'],
  options: [{ label: value, value, structuredValue: { kind: slot, value } as EditQuestionItem['answerValue'] }],
});

const continuedQuestion = (): EditQuestionItem => ({
  id: 'q_continued', question: '투여 조치?', slot: 'drug_action', status: 'answered',
  targetDrug: '합성약 A', targetAdr: '발진', selectedOption: 'continued',
  answerValue: { kind: 'drug_action', value: 'continued' },
  options: [{ label: '유지', value: 'continued', structuredValue: { kind: 'drug_action', value: 'continued' } }],
});

describe('PR #219 후속 4건 합성 회귀 테스트', () => {
  test('1) 표 회복됨이어도 검토의견의 원문 없는 ANC 300 / AST 480 / CK 9000 경고를 각각 1건씩 유지한다', () => {
    const c = makeCase({ detail: '2026-01-05 합성약 A 투여 후 2026-01-07 발진 발생. 중단 후 회복됨.' });
    const applied = applyReviewResponse(c, {
      ok: true, cleanReply: '', warnings: [],
      data: {
        opinion: '중단 후 발진이 호전되었다. ANC 300, AST 480, CK 9000 확인됨.',
        causality: { pairs: [makeAiPair()] },
      },
    });
    expect(applied.guardrailWarnings.filter((w) => w.includes('ANC 300'))).toHaveLength(1);
    expect(applied.guardrailWarnings.filter((w) => w.includes('AST 480'))).toHaveLength(1);
    expect(applied.guardrailWarnings.filter((w) => w.includes('CK 9000'))).toHaveLength(1);
    expect(applied.guardrailWarnings.some((w) => w.includes('근거가 없습니다'))).toBe(false);
  });

  test('2) 문항 없는 고점 요약(9/5)은 역전·호전없음·질환 모순 시 척도별 미평가+안내(미응답 아님), 정정·무모순·저점은 보존+안내', async () => {
    const summaryOnly = {
      id: 'ai_sum', term: '발진', drug: '합성약 A',
      who: 'Probable (상당히 확실함)', kor: '9점 (Probable)', naranjo: '5점 (Probable)',
      ctcae: 'CTCAE G1 · 비중대', sae: '비중대', outcome: '회복됨',
    };
    const cases: Array<[string, AdrCase]> = [
      ['표 날짜 역전', makeCase({ suspectRows: [makeSuspect({ startDate: '2026-01-10' })] })],
      ['평가자 호전 없음', makeCase({ editQuestionItems: [answerQuestion('dechallenge', 'no')] })],
      ['평가자 질환 원인', makeCase({ editQuestionItems: [answerQuestion('alternative_cause', 'disease')] })],
    ];
    for (const [label, target] of cases) {
      const [pair] = await buildPairEvalsForCase(target, 'clinical', [summaryOnly]);
      expect([pair.kor, pair.naranjo], label).toEqual(['미평가', '미평가']);
      expect(pair.scaleConflict, label).toContain('한국형: 확인된 사실과 맞지 않아 요약 점수를 쓰지 않음');
      expect(pair.scaleConflict, label).toContain('Naranjo: 확인된 사실과 맞지 않아 요약 점수를 쓰지 않음');
      expect(pair.gradeConflict, label).not.toContain('척도 미응답');
      expect([pair.aiKor, pair.aiNaranjo], label).toEqual(['9점 (Probable)', '5점 (Probable)']);
    }

    // 날짜 역전 저장/재열람 후 정정하면 원답(9/5)을 복원하고 총점만 제시됨 안내를 남긴다.
    const [reversed] = await buildPairEvalsForCase(cases[0][1], 'clinical', replaceAiPairEvals([summaryOnly]));
    const reopened = JSON.parse(JSON.stringify(reversed)) as PairEval;
    const [restored] = await buildPairEvalsForCase(makeCase(), 'clinical', [reopened]);
    expect([restored.kor, restored.naranjo]).toEqual(['9점 (Probable)', '5점 (Probable)']);
    expect(restored.scaleConflict).toBe('한국형: 문항 없이 총점만 제시됨 · Naranjo: 문항 없이 총점만 제시됨');
    expect(restored.gradeConflict).toBe(restored.scaleConflict);
    expect(needsGradeCheck(restored)).toBe(false);

    // 모순 없음(alternative_cause: 'none')도 9/5 유지 + 문항 없이 총점만 제시됨.
    const [noConflict] = await buildPairEvalsForCase(
      makeCase({ editQuestionItems: [answerQuestion('alternative_cause', 'none')] }),
      'clinical',
      [summaryOnly],
    );
    expect([noConflict.kor, noConflict.naranjo]).toEqual(['9점 (Probable)', '5점 (Probable)']);
    expect(noConflict.scaleConflict).toContain('문항 없이 총점만 제시됨');
    expect(needsGradeCheck(noConflict)).toBe(false);

    // 양립 가능한 낮은 점수(3/2)는 확정 부정에서도 버리지 않고 다른 척도 문항도 보존한다.
    const [lowKept] = await buildPairEvalsForCase(cases[1][1], 'clinical', [{
      ...summaryOnly, who: 'Possible (가능함)', kor: '3점 (Possible)', naranjo: '2점 (Possible)',
    }]);
    expect([lowKept.kor, lowKept.naranjo]).toEqual(['3점 (Possible)', '2점 (Possible)']);
    expect(lowKept.scaleConflict).toContain('문항 없이 총점만 제시됨');

    const [mixed] = await buildPairEvalsForCase(cases[2][1], 'clinical', [{
      ...summaryOnly, korItems: baseKor(),
    }]);
    expect(mixed.korItems).toHaveLength(8);
    expect(mixed.naranjo).toBe('미평가');
    expect(mixed.scaleConflict).toContain('Naranjo: 확인된 사실과 맞지 않아 요약 점수를 쓰지 않음');
  });

  test('3) 표 빈칸/알 수 없음 + 본문 호전 기록은 미상/근거없음 안내만 생략하고 반대 서술 차단·검사 경고·표 미회복 우선은 유지한다', async () => {
    for (const outcome of ['', '알 수 없음'] as const) {
      const c = makeCase({ detail: '중단 후 발진 호전됨.', adrRows: [makeAdr({ outcome })] });
      const [pair] = await buildPairEvalsForCase(c, 'clinical', [makeAiPair({ outcome })]);
      expect([pair.kor, pair.naranjo, pair.who, pair.whoBlocked, pair.gradeConflict], outcome).toEqual([
        '9점 (Probable)', '5점 (Probable)', 'Probable (상당히 확실함)', undefined, undefined,
      ]);
      expect(kaersCopyWarnings({ ...c, evalSummary: { ...c.evalSummary, who: pair.who, pairEvals: [pair] } }), outcome).toEqual([]);

      const applied = applyReviewResponse(c, {
        ok: true, cleanReply: '', warnings: [],
        data: {
          opinion: '중단 후 발진이 호전되었다.',
          causality: { pairs: [makeAiPair({ outcome })] },
        },
      });
      expect(applied.guardrailWarnings, outcome).toEqual([]);

      // 본문 호전만으로 반대 서술 모순 경고나 차단으로 바꾸지 않으며, 검사 수치 경고는 유지한다.
      const opposite = applyReviewResponse(c, {
        ok: true, cleanReply: '', warnings: [],
        data: {
          opinion: '중단 후 호전되지 않았다. ANC 300.',
          causality: { pairs: [makeAiPair({ outcome })] },
        },
      });
      expect(opposite.guardrailWarnings.some((w) => w.includes('ANC 300')), outcome).toBe(true);
      expect(opposite.guardrailWarnings.some((w) => w.includes('모순')), outcome).toBe(false);
    }

    // 본문에도 호전 기록이 없으면 미상·근거 없음 안내를 유지한다.
    const noRecovery = makeCase({ detail: '합성약 A 투여 후 발진 발생.', adrRows: [makeAdr({ outcome: '' })] });
    const [unknownPair] = await buildPairEvalsForCase(noRecovery, 'clinical', [makeAiPair({ outcome: '' })]);
    expect(unknownPair.gradeConflict).toContain('중단 후 호전 여부 미상');
    const noRecoveryApplied = applyReviewResponse(noRecovery, {
      ok: true, cleanReply: '', warnings: [],
      data: {
        opinion: '중단 후 발진이 호전되었다.',
        causality: { pairs: [makeAiPair({ outcome: '' })] },
      },
    });
    expect(noRecoveryApplied.guardrailWarnings.some((w) => w.includes('근거가 없습니다'))).toBe(true);

    // 표 미회복은 본문 호전보다 우선한다.
    const tableUnrecovered = makeCase({ detail: '중단 후 발진 호전됨.', adrRows: [makeAdr({ outcome: '회복되지 않음' })] });
    const [unrecPair] = await buildPairEvalsForCase(tableUnrecovered, 'clinical', [makeAiPair({ outcome: '회복되지 않음' })]);
    expect(unrecPair.gradeConflict).toContain('중단 후 호전 여부 미상');
    expect(unrecPair.gradeConflict).toContain('표 결과(미회복)와 AI 호전 점수 충돌');
    const unrecApplied = applyReviewResponse(tableUnrecovered, {
      ok: true, cleanReply: '', warnings: [],
      data: {
        opinion: '중단 후 발진이 호전되었다.',
        causality: { pairs: [makeAiPair({ outcome: '회복되지 않음' })] },
      },
    });
    expect(unrecApplied.guardrailWarnings.some((w) => w.includes('근거가 없습니다'))).toBe(true);
  });

  test('4) 평가자 예/아니오 직접 답변 시 표 미회복 충돌 안내를 생략하고 무답·continued·열림은 유지한다', async () => {
    const yesCase = makeCase({
      adrRows: [makeAdr({ outcome: '회복되지 않음' })],
      editQuestionItems: [answerQuestion('dechallenge', 'yes')],
    });
    const [yesPair] = await buildPairEvalsForCase(yesCase, 'clinical', [makeAiPair({ outcome: '회복되지 않음' })]);
    expect([yesPair.kor, yesPair.naranjo, yesPair.who, yesPair.whoBlocked, yesPair.gradeConflict]).toEqual([
      '9점 (Probable)', '5점 (Probable)', 'Probable (상당히 확실함)', undefined, undefined,
    ]);
    expect(kaersCopyWarnings({ ...yesCase, evalSummary: { ...yesCase.evalSummary, who: yesPair.who, pairEvals: [yesPair] } })).toEqual([]);

    const noCase = makeCase({
      adrRows: [makeAdr({ outcome: '회복되지 않음' })],
      editQuestionItems: [answerQuestion('dechallenge', 'no')],
    });
    const [noPair] = await buildPairEvalsForCase(noCase, 'clinical', [makeAiPair({ outcome: '회복되지 않음' })]);
    expect(noPair.gradeConflict).toContain('중단 후 호전 없음');
    expect(noPair.gradeConflict).not.toContain('표 결과(미회복)와 AI 호전 점수 충돌');

    const openQuestion: EditQuestionItem = {
      id: 'q_open', question: 'dechallenge?', slot: 'dechallenge', status: 'open',
      targetDrug: '합성약 A', targetAdr: '발진', options: [],
    };
    for (const [label, items] of [
      ['무답', []],
      ['continued', [continuedQuestion()]],
      ['열림', [openQuestion]],
    ] as const) {
      const c = makeCase({ adrRows: [makeAdr({ outcome: '회복되지 않음' })], editQuestionItems: [...items] });
      const [pair] = await buildPairEvalsForCase(c, 'clinical', [makeAiPair({ outcome: '회복되지 않음' })]);
      expect(pair.gradeConflict, label).toContain('표 결과(미회복)와 AI 호전 점수 충돌');
    }
  });
});
