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

  test('2) 문항 없는 고점 요약은 역전·호전없음·질환 원인이 있어도 AI가 쓴 그대로 두고, 등급 안내만 붙인다', async () => {
    const summaryOnly = {
      id: 'ai_sum', term: '발진', drug: '합성약 A',
      who: 'Probable (상당히 확실함)', kor: '9점 (Probable)', naranjo: '5점 (Probable)',
      ctcae: 'CTCAE G1 · 비중대', sae: '비중대', outcome: '회복됨',
    };
    const cases: Array<[string, AdrCase, string]> = [
      ['표 날짜 역전', makeCase({ suspectRows: [makeSuspect({ startDate: '2026-01-10' })] }), '투약 전에'],
      ['평가자 호전 없음', makeCase({ editQuestionItems: [answerQuestion('dechallenge', 'no')] }), '중단 후 호전 없음'],
      ['평가자 질환 원인', makeCase({ editQuestionItems: [answerQuestion('alternative_cause', 'disease')] }), '다른 원인'],
    ];
    for (const [label, target, reason] of cases) {
      const [pair] = await buildPairEvalsForCase(target, 'clinical', [summaryOnly]);
      expect([pair.who, pair.kor, pair.naranjo, pair.korItems], label).toEqual([summaryOnly.who, '9점 (Probable)', '5점 (Probable)', undefined]);
      expect(pair.gradeConflict, label).toContain(reason);
      expect(pair.scaleConflict, label).toBeUndefined();
    }
    const [reversed] = await buildPairEvalsForCase(cases[0][1], 'clinical', replaceAiPairEvals([summaryOnly]));
    const [restored] = await buildPairEvalsForCase(makeCase(), 'clinical', [JSON.parse(JSON.stringify(reversed)) as PairEval]);
    expect([restored.kor, restored.naranjo, restored.gradeConflict]).toEqual(['9점 (Probable)', '5점 (Probable)', undefined]);
    expect(needsGradeCheck(restored)).toBe(false);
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
    expect(unknownPair.gradeConflict).toContain('중단 후 경과를 알 수 없음');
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
    expect(unrecPair.gradeConflict).toContain('표 결과가 미회복');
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
    for (const [label, items, reason] of [
      ['무답', [], '표 결과가 미회복'],
      ['continued', [continuedQuestion()], '계속 투여'],
      ['열림', [openQuestion], '표 결과가 미회복'],
    ] as const) {
      const c = makeCase({ adrRows: [makeAdr({ outcome: '회복되지 않음' })], editQuestionItems: [...items] });
      const [pair] = await buildPairEvalsForCase(c, 'clinical', [makeAiPair({ outcome: '회복되지 않음' })]);
      expect(pair.gradeConflict, label).toContain(reason);
    }
  });
});
