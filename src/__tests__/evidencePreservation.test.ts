import { describe, expect, test, vi } from 'vitest';
import { createBlankCase, DEFAULT_REPORT_CONFIG } from '../data/seedCases';
import type { AdrCase, AdrRow, EditQuestionItem, PairEval, SuspectRow } from '../types/adr';
import { buildDefaultKorItems, buildDefaultNaranjoItems, deriveClinicalFacts } from '../domain/evalChecklist';
import { buildPairEvalsForCase } from '../workspace/pairEvaluation';
import { applyScopedAnswers } from '../workspace/clarificationApply';
import { applyCaseCausalityFromFacts } from '../workspace/caseCausality';
import * as tauriClinical from '../services/tauri/clinical';

function adrData(over: Partial<AdrRow> = {}): AdrRow {
  return { term: '', meddra: '', startDate: '', endDate: '', timeNote: '', outcome: '', sae: '', action: '', ...over };
}

function suspectData(over: Partial<SuspectRow> = {}): SuspectRow {
  return {
    drug: '', kpicQuery: '', dose: '', doseNote: '', freq: '', interval: '', startDate: '',
    endDate: '', indication: '', meddraCode: '', action: '', rechallenge: '', lot: '', ...over,
  };
}

function notImprovedCase(over: Partial<AdrCase> = {}): AdrCase {
  return {
    ...createBlankCase(),
    id: 'evidence_not_improved',
    isBlank: false,
    detail: '합성약 A 투여 후 발진이 발생했고 중단 후에도 발진이 지속되었다.',
    adrRows: [adrData({ term: '발진', startDate: '2026-01-02', outcome: '회복되지 않음' })],
    suspectRows: [suspectData({ drug: '합성약 A', startDate: '2026-01-01', action: '투여중지' })],
    ...over,
  };
}

function aiChecklist(c: AdrCase) {
  const facts = deriveClinicalFacts(c)!;
  const korItems = buildDefaultKorItems(facts, c).map((item, index) =>
    index === 0 ? { ...item, note: 'AI 문항 보존' } : item);
  const naranjoItems = buildDefaultNaranjoItems(facts, c).map((item, index) =>
    index === 0 ? { ...item, note: 'AI 나란조 보존' } : item);
  return { korItems, naranjoItems };
}

function question(over: Partial<EditQuestionItem> = {}): EditQuestionItem {
  return {
    id: 'q1', question: '확인 질문', options: [], status: 'deferred',
    targetDrug: '합성약 A', targetAdr: '발진', ...over,
  } as EditQuestionItem;
}

describe('C2 — WHO 상향 차단과 한국형·Naranjo·확인 답변 보존', () => {
  test('평가자 호전 없음으로 WHO 상향이 차단되어도 AI가 준 유효한 한국형·Naranjo 문항은 지우지 않는다', async () => {
    const answerNo = question({
      id: 'q_no', slot: 'dechallenge', status: 'answered', selectedOption: '아니오',
      answerValue: { kind: 'dechallenge', value: 'no' },
      options: [{ label: '아니오', value: '아니오', structuredValue: { kind: 'dechallenge', value: 'no' } }],
    });
    const c = notImprovedCase({ editQuestionItems: [answerNo] });
    const { korItems, naranjoItems } = aiChecklist(c);
    const result = await buildPairEvalsForCase(c, 'clinical', [{
      id: 'ai_probable',
      term: '발진',
      drug: '합성약 A',
      who: 'Probable (상당히 확실함)',
      kor: '7점 (Probable)',
      naranjo: '5점 (Probable)',
      korItems,
      naranjoItems,
      ctcae: 'CTCAE G2 · 비중대',
      sae: '비중대',
      outcome: '회복되지 않음',
    }]);
    const pair = result[0];
    expect(pair.who).toContain('Possible');
    expect(pair.who).not.toMatch(/Probable|Certain/);
    expect(pair.gradeConflict).toContain('중단 후 호전 없음');
    expect(pair.korItems?.some((item) => item.note === 'AI 문항 보존')).toBe(true);
    expect(pair.naranjoItems?.some((item) => item.note === 'AI 나란조 보존')).toBe(true);
    expect(pair.kor).not.toBe('미평가');
    expect(pair.naranjo).not.toBe('미평가');
    expect(pair.source).toBe('ai');
  });

  test('확인 질문 상태(미상·보류·재개방·열림)가 쌍을 버리지 않고 미확인 안내와 AI 문항을 보존한다', async () => {
    for (const status of ['deferred', 'open', 'reopened', 'unknown'] as const) {
      const c = notImprovedCase({
        editQuestionItems: [question({ status, slot: 'dechallenge' })],
      });
      const { korItems, naranjoItems } = aiChecklist(c);
      const result = await buildPairEvalsForCase(c, 'clinical', [{
        id: 'ai_probable',
        term: '발진', drug: '합성약 A', who: 'Probable (상당히 확실함)',
        kor: '7점 (Probable)', naranjo: '5점 (Probable)', korItems, naranjoItems,
        ctcae: '', sae: '비중대', outcome: '회복되지 않음',
      }]);
      expect(result).toHaveLength(1);
      expect(result[0].who, status).toBe('Probable (상당히 확실함)');
      expect(result[0].whoBlocked, status).toBeUndefined();
      expect(result[0].gradeConflict, status).toContain('중단 후 호전 여부 미상');
      expect(result[0].korItems?.some((item) => item.note === 'AI 문항 보존'), status).toBe(true);
      expect(result[0].naranjoItems?.some((item) => item.note === 'AI 나란조 보존'), status).toBe(true);
    }
  });

  test('관련 없는 슬롯의 확인 질문이 있어도 기존 AI 쌍과 문항을 버리지 않는다', async () => {
    const c = notImprovedCase({
      detail: '합성약 A 투여 후 발진. 중단 후 경과 기록 없음.',
      adrRows: [adrData({ term: '발진', startDate: '2026-01-02', outcome: '모름' })],
      editQuestionItems: [question({ status: 'deferred', slot: 'onset' })],
    });
    const { korItems, naranjoItems } = aiChecklist(c);
    const facts = deriveClinicalFacts(c)!;
    const baseline = await buildPairEvalsForCase({ ...c, editQuestionItems: [] }, 'clinical', []);
    expect(baseline).toHaveLength(1);
    const result = await buildPairEvalsForCase(c, 'clinical', [{
      id: 'ai_same', term: '발진', drug: '합성약 A',
      who: baseline[0].who, kor: baseline[0].kor, naranjo: baseline[0].naranjo,
      korItems, naranjoItems, ctcae: 'CTCAE G2', sae: '비중대', outcome: '모름',
    }]);
    expect(result).toHaveLength(1);
    expect(result[0].korItems?.some((item) => item.note === 'AI 문항 보존')).toBe(true);
    expect(result[0].naranjoItems?.some((item) => item.note === 'AI 나란조 보존')).toBe(true);
    expect(facts.temporalOk).not.toBe(false);
  });

  test('답변·미상·보류·재개방·모순 답변을 보존하고 충돌은 사실에서 차단한다', () => {
    const base = notImprovedCase();
    const withQuestions = (items: EditQuestionItem[]) => ({ ...base, editQuestionItems: items });
    const answer = (id: string, value: 'yes' | 'no'): EditQuestionItem => question({
      id, slot: 'dechallenge', status: 'answered', selectedOption: value === 'yes' ? '예' : '아니오',
      answerValue: { kind: 'dechallenge', value },
      options: [{ label: value === 'yes' ? '예' : '아니오', value: value === 'yes' ? '예' : '아니오', structuredValue: { kind: 'dechallenge', value } }],
    });

    expect(applyScopedAnswers(withQuestions([answer('yes', 'yes')]), '합성약 A', '발진', { dechallengeImproved: false }).dechallengeImproved).toBe(true);
    expect(applyScopedAnswers(withQuestions([answer('no', 'no')]), '합성약 A', '발진', { dechallengeImproved: true }).dechallengeImproved).toBe(false);

    for (const status of ['open', 'reopened', 'deferred', 'unknown', 'not_applicable'] as const) {
      const answers = applyScopedAnswers(
        withQuestions([question({ id: status, slot: 'dechallenge', status })]),
        '합성약 A', '발진', { dechallengeImproved: true },
      );
      expect(answers.dechallengeImproved, status).toBeNull();
    }

    const conflicting = applyScopedAnswers(
      withQuestions([answer('yes', 'yes'), answer('no', 'no')]),
      '합성약 A', '발진', { dechallengeImproved: true },
    );
    expect(conflicting.dechallengeImproved).toBeNull();

    const alternative = (id: string, value: 'disease' | 'other_drug'): EditQuestionItem => question({
      id, slot: 'alternative_cause', status: 'answered', selectedOption: value,
      answerValue: { kind: 'alternative_cause', value },
      options: [{ label: value, value, structuredValue: { kind: 'alternative_cause', value } }],
    });
    const conflictAlternative = applyScopedAnswers(
      withQuestions([alternative('a', 'disease'), alternative('b', 'other_drug')]),
      '합성약 A', '발진', { nonDrugExplain: true, concomCanExplain: true },
    );
    // 두 답이 서로 달라도 둘 다 대체 원인을 가리킨다. 낮출 근거는 남긴다.
    expect(conflictAlternative).toMatchObject({ nonDrugExplain: true, concomCanExplain: true });

    for (const status of ['open', 'reopened', 'deferred', 'unknown', 'not_applicable'] as const) {
      const undecided = applyScopedAnswers(
        withQuestions((['dechallenge', 'rechallenge', 'alternative_cause'] as const).map((slot) => question({ id: slot, slot, status }))),
        '합성약 A', '발진', { dechallengeImproved: false, rechallengeRecurred: false, nonDrugExplain: true, concomCanExplain: false },
      );
      expect(undecided, status).toEqual({ dechallengeImproved: false, rechallengeRecurred: false, nonDrugExplain: true, concomCanExplain: null });
    }
  });

  test('평가자 아니오 답변 뒤 재계산해도 등급·문항·의견 요약이 같은 판정을 가리키고 최초 차단 사유를 유지한다', async () => {
    vi.spyOn(tauriClinical, 'evaluateCausalitySafe').mockResolvedValue(null);
    const answerNo = question({
      id: 'q_replay_no', slot: 'dechallenge', status: 'answered', selectedOption: '아니오',
      answerValue: { kind: 'dechallenge', value: 'no' },
      options: [{ label: '아니오', value: '아니오', structuredValue: { kind: 'dechallenge', value: 'no' } }],
    });
    const c = notImprovedCase({ editQuestionItems: [answerNo] });
    const { korItems, naranjoItems } = aiChecklist(c);
    const prevPair: PairEval = {
      id: 'ai_replay', term: '발진', drug: '합성약 A',
      who: 'Probable (상당히 확실함)', kor: '7점 (Probable)', naranjo: '5점 (Probable)',
      korItems, naranjoItems, ctcae: 'CTCAE G2', sae: '비중대', outcome: '회복되지 않음',
    };
    const before = await buildPairEvalsForCase(c, 'clinical', [prevPair]);
    expect(before[0].gradeConflict).toContain('중단 후 호전 없음');

    const recomputed = await applyCaseCausalityFromFacts(
      {
        ...c,
        opinionPartsText: { clinical: '합성약 A 투여 후 발진.', concomDiff: '', literature: '', severity: '', rechallenge: '' },
        evalSummary: { ...c.evalSummary, pairEvals: [prevPair] },
      },
      'clinical',
      DEFAULT_REPORT_CONFIG,
    );
    const pair = recomputed.evalSummary.pairEvals![0];
    expect(pair.who).toBe(before[0].who);
    expect(pair.gradeConflict).toContain('중단 후 호전 없음');
    expect(pair.korItems?.some((item) => item.note === 'AI 문항 보존')).toBe(true);
    expect(pair.naranjoItems?.some((item) => item.note === 'AI 나란조 보존')).toBe(true);
    expect(recomputed.evalSummary.who).toBe(pair.who);
    expect(recomputed.evalSummary.kor).toBe(pair.kor);
    expect(recomputed.evalSummary.naranjo).toBe(pair.naranjo);
    // 재계산 뒤 검토의견도 최종 등급과 같은 값을 가리킨다.
    expect(recomputed.opinion).toContain('Possible');
  });

  test('확정된 dechallenge=no와 모순되는 AI 문항만 제외·재계산하고 WHO는 Possible로 유지한다', async () => {
    const answerNo = question({
      id: 'q_dechallenge_no', slot: 'dechallenge', status: 'answered', selectedOption: '아니오',
      answerValue: { kind: 'dechallenge', value: 'no' },
      options: [{ label: '아니오', value: '아니오', structuredValue: { kind: 'dechallenge', value: 'no' } }],
    });
    const c = notImprovedCase({ editQuestionItems: [answerNo] });
    const facts = deriveClinicalFacts(c)!;
    expect(facts.dechallengeImproved).toBe(false);
    const korItems = buildDefaultKorItems(facts, c).map((item, index) =>
      index === 1 ? { ...item, state: 'ok' as const, score: 3, note: '중단 후 호전 확인(모순)' } : item);
    const naranjoItems = buildDefaultNaranjoItems(facts, c).map((item, index) =>
      index === 2 ? { ...item, state: 'ok' as const, score: 1, note: '중단 후 호전 확인(모순)' } : item);
    const result = await buildPairEvalsForCase(c, 'clinical', [{
      id: 'ai_contradict_dechallenge', term: '발진', drug: '합성약 A',
      who: 'Probable (상당히 확실함)', kor: '6점 (Probable)', naranjo: '3점 (Possible)',
      korItems, naranjoItems, ctcae: 'CTCAE G2', sae: '비중대', outcome: '회복되지 않음',
    }]);
    const pair = result[0];
    expect(pair.who).toContain('Possible');
    expect(pair.who).not.toMatch(/Probable|Certain/);
    expect(pair.gradeConflict).toContain('중단 후 호전 없음');
    const korDechallenge = pair.korItems?.find((item) => item.label.startsWith('2.'));
    expect(korDechallenge).toMatchObject({ state: 'no', score: -2 });
    expect(korDechallenge?.note).not.toContain('모순');
    const naranjoDechallenge = pair.naranjoItems?.find((item) => item.label.startsWith('3.'));
    expect(naranjoDechallenge).toMatchObject({ score: 0 });
    expect(pair.kor).toBe('1점 (Unlikely)');
    expect(pair.naranjo).toBe('2점 (Possible)');
    expect(pair.kor).not.toContain('6점');
    expect(pair.naranjo).not.toContain('3점');
  });

  test('모순 문항만 제외하고 독립적으로 유효한 AI 문항·사용자 잠금은 보존한다', async () => {
    const answerNo = question({
      id: 'q_dechallenge_no', slot: 'dechallenge', status: 'answered', selectedOption: '아니오',
      answerValue: { kind: 'dechallenge', value: 'no' },
      options: [{ label: '아니오', value: '아니오', structuredValue: { kind: 'dechallenge', value: 'no' } }],
    });
    const c = notImprovedCase({ editQuestionItems: [answerNo] });
    const facts = deriveClinicalFacts(c)!;
    const korItems = buildDefaultKorItems(facts, c).map((item, index) => {
      if (index === 1) return { ...item, state: 'ok' as const, score: 3, note: '중단 후 호전 확인(모순)' };
      if (index === 2) return { ...item, state: 'ok' as const, score: 1, note: 'AI 독립 문항 보존' };
      return item;
    });
    const naranjoItems = buildDefaultNaranjoItems(facts, c).map((item, index) => {
      if (index === 2) return { ...item, state: 'ok' as const, score: 1, note: '중단 후 호전 확인(모순)' };
      if (index === 3) return { ...item, state: 'no' as const, score: -1, note: 'AI 독립 재투여 음성 문항' };
      return item;
    });
    const result = await buildPairEvalsForCase(c, 'clinical', [{
      id: 'ai_mixed', term: '발진', drug: '합성약 A',
      who: 'Probable (상당히 확실함)', kor: '7점 (Probable)', naranjo: '2점 (Possible)',
      korItems, naranjoItems, ctcae: 'CTCAE G2', sae: '비중대', outcome: '회복되지 않음',
    }]);
    const pair = result[0];
    expect(pair.korItems?.find((item) => item.label.startsWith('2.'))).toMatchObject({ score: -2 });
    expect(pair.korItems?.find((item) => item.label.startsWith('3.'))).toMatchObject({
      state: 'ok', score: 1, note: 'AI 독립 문항 보존',
    });
    expect(pair.korItems?.some((item) => item.note.includes('모순'))).toBe(false);
    expect(pair.naranjoItems?.find((item) => item.label.startsWith('3.'))).toMatchObject({ score: 0 });
    expect(pair.naranjoItems?.find((item) => item.label.startsWith('4.'))).toMatchObject({
      state: 'no', score: -1, note: 'AI 독립 재투여 음성 문항',
    });
    expect(pair.naranjoItems?.some((item) => item.note.includes('모순'))).toBe(false);
    expect(pair.kor).toBe('2점 (Possible)');
    expect(pair.naranjo).toBe('1점 (Possible)');

    // 사용자가 직접 잠근 문항은 확인된 사실과 달라도 그대로 보존한다.
    const lockedKor = korItems.map((item, index) =>
      index === 1 ? { ...item, state: 'ok' as const, score: 3, note: '사용자 잠금', locked: true } : item);
    const locked = await buildPairEvalsForCase(c, 'clinical', [{
      id: 'ai_locked', term: '발진', drug: '합성약 A',
      who: 'Possible (가능함)', kor: '2점 (Possible)', naranjo: '2점 (Possible)',
      korItems: lockedKor, naranjoItems, ctcae: 'CTCAE G2', sae: '비중대', outcome: '회복되지 않음',
    }]);
    expect(locked[0].korItems?.find((item) => item.label.startsWith('2.'))).toMatchObject({
      state: 'ok', score: 3, note: '사용자 잠금', locked: true,
    });
  });

  test('미상·보류·재개방 상태에서는 이전 판정을 확정 사실로 강제하지 않는다', async () => {
    for (const status of ['deferred', 'open', 'reopened', 'unknown'] as const) {
      const c = notImprovedCase({
        detail: '합성약 A 투여 후 발진. 중단 후 경과 기록 없음.',
        adrRows: [adrData({ term: '발진', startDate: '2026-01-02', outcome: '모름' })],
        editQuestionItems: [question({ status, slot: 'dechallenge' })],
      });
      const facts = deriveClinicalFacts(c)!;
      expect(facts.dechallengeImproved, status).toBeNull();
      const korItems = buildDefaultKorItems(facts, c).map((item, index) =>
        index === 1 ? { ...item, state: 'ok' as const, score: 3, note: 'AI 중단 후 호전 해석' } : item);
      const naranjoItems = buildDefaultNaranjoItems(facts, c).map((item, index) =>
        index === 2 ? { ...item, state: 'ok' as const, score: 1, note: 'AI 중단 후 호전 해석' } : item);
      const result = await buildPairEvalsForCase(c, 'clinical', [{
        id: 'ai_pending', term: '발진', drug: '합성약 A',
        who: 'Possible (가능함)', kor: '4점 (Possible)', naranjo: '3점 (Possible)',
        korItems, naranjoItems, ctcae: 'CTCAE G2', sae: '비중대', outcome: '모름',
      }]);
      expect(result[0].korItems?.some((item) => item.note === 'AI 중단 후 호전 해석'), status).toBe(true);
      expect(result[0].naranjoItems?.some((item) => item.note === 'AI 중단 후 호전 해석'), status).toBe(true);
    }
  });

  test('새 객관적 근거로 중단 후 호전이 확인되면 정상 재계산해 AI 문항을 반영한다', async () => {
    const answerYes = question({
      id: 'q_dechallenge_yes', slot: 'dechallenge', status: 'answered', selectedOption: '예',
      answerValue: { kind: 'dechallenge', value: 'yes' },
      options: [{ label: '예', value: '예', structuredValue: { kind: 'dechallenge', value: 'yes' } }],
    });
    const improved = notImprovedCase({
      detail: '합성약 A 투여 후 발진이 발생했고 중단 후 발진이 호전되었다.',
      adrRows: [adrData({ term: '발진', startDate: '2026-01-02', outcome: '회복됨' })],
      editQuestionItems: [answerYes],
    });
    const facts = deriveClinicalFacts(improved)!;
    expect(facts.dechallengeImproved).toBe(true);
    const korItems = buildDefaultKorItems(facts, improved).map((item, index) =>
      index === 1 ? { ...item, state: 'ok' as const, score: 3, note: 'AI 호전 문항' } : item);
    const naranjoItems = buildDefaultNaranjoItems(facts, improved).map((item, index) =>
      index === 2 ? { ...item, state: 'ok' as const, score: 1, note: 'AI 호전 문항' } : item);
    const result = await buildPairEvalsForCase(improved, 'clinical', [{
      id: 'ai_improved', term: '발진', drug: '합성약 A',
      who: 'Probable (상당히 확실함)', kor: '6점 (Probable)', naranjo: '3점 (Possible)',
      korItems, naranjoItems, ctcae: 'CTCAE G2', sae: '비중대', outcome: '회복됨',
    }]);
    const pair = result[0];
    expect(pair.korItems?.some((item) => item.note === 'AI 호전 문항')).toBe(true);
    expect(pair.naranjoItems?.some((item) => item.note === 'AI 호전 문항')).toBe(true);
    expect(pair.kor).toBe('6점 (Probable)');
    expect(pair.naranjo).toBe('3점 (Possible)');
    expect(pair.gradeConflict).toBeUndefined();
    expect(pair.who).toContain('Probable');
  });

  test('복수 약물·복수 사건에서 모순 문항은 해당 쌍에서만 제외하고 다른 쌍의 AI 문항은 보존한다', async () => {
    const answerNo = question({
      id: 'q_a_no', slot: 'dechallenge', status: 'answered', selectedOption: '아니오',
      answerValue: { kind: 'dechallenge', value: 'no' },
      options: [{ label: '아니오', value: '아니오', structuredValue: { kind: 'dechallenge', value: 'no' } }],
      targetDrug: '합성약 A', targetAdr: '발진',
    });
    const c: AdrCase = {
      ...notImprovedCase({
        detail: '합성약 A 투여 후 발진이 발생했고 중단 후에도 지속되었다. 합성약 B 투여 후 두통이 발생했고 중단 후 호전되었다.',
        adrRows: [
          adrData({ term: '발진', startDate: '2026-01-02', outcome: '회복되지 않음' }),
          adrData({ term: '두통', startDate: '2026-01-04', outcome: '회복됨' }),
        ],
        suspectRows: [
          suspectData({ drug: '합성약 A', startDate: '2026-01-01', action: '투여중지' }),
          suspectData({ drug: '합성약 B', startDate: '2026-01-03', action: '투여중지' }),
        ],
        editQuestionItems: [answerNo],
      }),
    };
    const buildItems = (note: string) => {
      const facts = deriveClinicalFacts(c)!;
      const baseKor = buildDefaultKorItems(facts, c).map((item, index) =>
        index === 1 ? { ...item, state: 'ok' as const, score: 3, note } : item);
      const baseNaranjo = buildDefaultNaranjoItems(facts, c).map((item, index) =>
        index === 2 ? { ...item, state: 'ok' as const, score: 1, note } : item);
      return { korItems: baseKor, naranjoItems: baseNaranjo };
    };
    const aItems = buildItems('A 모순 중단 호전');
    const bItems = buildItems('B 정상 중단 호전');
    const result = await buildPairEvalsForCase(c, 'clinical', [
      {
        id: 'ai_a', term: '발진', drug: '합성약 A', who: 'Probable (상당히 확실함)',
        kor: '6점 (Probable)', naranjo: '3점 (Possible)', ...aItems,
        ctcae: '', sae: '비중대', outcome: '회복되지 않음',
      },
      {
        id: 'ai_b', term: '두통', drug: '합성약 B', who: 'Probable (상당히 확실함)',
        kor: '6점 (Probable)', naranjo: '3점 (Possible)', ...bItems,
        ctcae: 'CTCAE G1', sae: '비중대', outcome: '회복됨',
      },
    ]);
    const pairA = result.find((pair) => pair.term === '발진' && pair.drug === '합성약 A');
    const pairB = result.find((pair) => pair.term === '두통' && pair.drug === '합성약 B');
    expect(pairA?.korItems?.some((item) => item.note === 'A 모순 중단 호전')).toBe(false);
    expect(pairA?.korItems?.find((item) => item.label.startsWith('2.'))).toMatchObject({ score: -2 });
    expect(pairA?.naranjoItems?.some((item) => item.note === 'A 모순 중단 호전')).toBe(false);
    expect(pairA?.who).toContain('Possible');
    expect(pairB?.korItems?.some((item) => item.note === 'B 정상 중단 호전')).toBe(true);
    expect(pairB?.naranjoItems?.some((item) => item.note === 'B 정상 중단 호전')).toBe(true);
    expect(pairB?.kor).toBe('6점 (Probable)');
    expect(pairB?.naranjo).toBe('3점 (Possible)');
  });
});

describe('CodeRabbit 재검토 — 인용 뒷받침과 AI 출처 경계', () => {
  test('AI 작성 문항이 모두 제외되고 잠금 문항만 남으면 source를 ai로 표시하지 않는다', async () => {
    const answerNo = question({
      id: 'q_dechallenge_no', slot: 'dechallenge', status: 'answered', selectedOption: '아니오',
      answerValue: { kind: 'dechallenge', value: 'no' },
      options: [{ label: '아니오', value: '아니오', structuredValue: { kind: 'dechallenge', value: 'no' } }],
    });
    const c = notImprovedCase({ editQuestionItems: [answerNo] });
    const lockedOnly = [{
      label: '2. 감량 또는 중단', state: 'ok' as const, score: 3, note: '사용자 잠금', locked: true,
    }];
    const result = await buildPairEvalsForCase(c, 'clinical', [{
      id: 'ai_locked_only', term: '발진', drug: '합성약 A',
      who: '', kor: '6점 (Probable)', naranjo: '', korItems: lockedOnly, naranjoItems: [],
      ctcae: '', sae: '비중대', outcome: '회복되지 않음',
    }]);
    expect(result[0].korItems?.find((item) => item.label.startsWith('2.'))).toMatchObject({ locked: true });
    expect(result[0].source).toBe('rule');
  });
});
