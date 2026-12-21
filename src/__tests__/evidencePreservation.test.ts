import { describe, expect, test, vi } from 'vitest';
import { createBlankCase, DEFAULT_REPORT_CONFIG } from '../data/seedCases';
import type { AdrCase, AdrRow, EditQuestionItem, PairEval, SuspectRow } from '../types/adr';
import { buildDefaultKorItems, buildDefaultNaranjoItems, deriveClinicalFacts } from '../domain/evalChecklist';
import { buildPairEvalsForCase } from '../workspace/pairEvaluation';
import { applyScopedAnswers } from '../workspace/clarificationApply';
import { applyCaseCausalityFromFacts } from '../workspace/caseCausality';
import * as tauriClinical from '../services/tauri/clinical';
import { verifySpanConTextGuard } from '../domain/verification/spanGuard';
import type { RowWithSpans } from '../domain/verification/types';
import type { AnnotationLike, SpanLike } from '../domain/verification/types';

const spans: SpanLike[] = [
  { spanId: 'S0001', rawExcerpt: '2026-12-01 합성약 A 투여 후 발진이 발생하였다.' },
  { spanId: 'S0002', rawExcerpt: '과거 2020년 발진 병력이 있었다.' },
  { spanId: 'S0003', rawExcerpt: '발진 없음. 피부 정상.' },
  { spanId: 'S0004', rawExcerpt: '혈압 120/80 mmHg 안정.' },
];
const annotations: AnnotationLike[] = [
  { spanId: 'S0001', polarity: 'affirmed', temporality: 'current', adminStatus: 'administered' },
  { spanId: 'S0002', polarity: 'affirmed', temporality: 'historical', adminStatus: 'unknown' },
  { spanId: 'S0003', polarity: 'negated', temporality: 'current', adminStatus: 'unknown' },
  { spanId: 'S0004', polarity: 'affirmed', temporality: 'current', adminStatus: 'administered' },
];

function adrRow(refs: string[]): RowWithSpans {
  return { term: '발진', evidenceSpans: refs.map((spanId) => ({ spanId })) };
}

describe('C1 — V1 현재 사건 인용과 과거력·부정 보조 인용 분리', () => {
  test('현재 사건을 뒷받침하는 인용만 있으면 통과한다', () => {
    const result = verifySpanConTextGuard({ adrRows: [adrRow(['S0001'])], spans, annotations });
    expect(result.ok).toBe(true);
    expect(result.violations).toEqual([]);
  });

  test('과거력만 인용하거나 부정만 인용하면 활성 이상반응으로 승격하지 않는다', () => {
    const historical = verifySpanConTextGuard({ adrRows: [adrRow(['S0002'])], spans, annotations });
    expect(historical.ok).toBe(false);
    expect(historical.violations[0].message).toContain('과거력');
    expect(historical.violations[0].details).toMatchObject({ reason: 'inactive_only', inactiveSpanIds: ['S0002'] });

    const negated = verifySpanConTextGuard({ adrRows: [adrRow(['S0003'])], spans, annotations });
    expect(negated.ok).toBe(false);
    expect(negated.violations[0].message).toContain('부정');
    expect(negated.violations[0].details).toMatchObject({ reason: 'inactive_only', inactiveSpanIds: ['S0003'] });
  });

  test('과거력·부정 인용이 현재 사건 인용과 섞이면 현재 행을 살리고 보조 인용으로 분리한다', () => {
    for (const auxiliary of ['S0002', 'S0003']) {
      const result = verifySpanConTextGuard({
        adrRows: [adrRow(['S0001', auxiliary])],
        spans,
        annotations,
      });
      expect(result.ok, auxiliary).toBe(true);
      expect(result.violations, auxiliary).toEqual([]);
      expect(result.warnings.some((line) => line.includes(auxiliary) && line.includes('보조 인용'))).toBe(true);
    }
  });

  test('과거력에 무관한 현재 스팬을 붙여도 승격하지 않는다', () => {
    const result = verifySpanConTextGuard({
      adrRows: [adrRow(['S0002', 'S0004'])],
      spans,
      annotations,
    });
    expect(result.ok).toBe(false);
    expect(result.violations[0].message).toContain('과거력');
    expect(result.violations[0].message).toContain('S0004');
    expect(result.violations[0].message).toContain('근거로 인정하지 않습니다');
    expect(result.violations[0].details).toMatchObject({
      reason: 'mixed_without_support',
      inactiveSpanIds: ['S0002'],
      unrelatedSpanIds: ['S0004'],
    });
  });

  test('부정 인용에 무관한 현재 스팬을 붙여도 승격하지 않는다', () => {
    const result = verifySpanConTextGuard({
      adrRows: [adrRow(['S0003', 'S0004'])],
      spans,
      annotations,
    });
    expect(result.ok).toBe(false);
    expect(result.violations[0].message).toContain('부정');
    expect(result.violations[0].details).toMatchObject({ reason: 'mixed_without_support' });
  });

  test('미투약·예정 스팬만 인용한 의심약·병용약은 실제 투약으로 승격하지 않고 혼합 인용은 유지한다', () => {
    const drugSpans: SpanLike[] = [
      { spanId: 'S10', rawExcerpt: '합성약 A 10mg 투여 시작.' },
      { spanId: 'S11', rawExcerpt: '합성약 A 10mg 예정 오더.' },
    ];
    const drugAnnotations: AnnotationLike[] = [
      { spanId: 'S10', polarity: 'affirmed', temporality: 'current', adminStatus: 'administered' },
      { spanId: 'S11', polarity: 'affirmed', temporality: 'scheduled_future', adminStatus: 'scheduled_future' },
    ];
    const onlyScheduled = verifySpanConTextGuard({
      suspectRows: [{ drug: '합성약 A', evidenceSpans: [{ spanId: 'S11' }] }],
      spans: drugSpans,
      annotations: drugAnnotations,
    });
    expect(onlyScheduled.ok).toBe(false);
    expect(onlyScheduled.violations[0].message).toContain('실제 투약으로 승격');

    const mixed = verifySpanConTextGuard({
      suspectRows: [{ drug: '합성약 A', evidenceSpans: [{ spanId: 'S11' }, { spanId: 'S10' }] }],
      spans: drugSpans,
      annotations: drugAnnotations,
    });
    expect(mixed.ok).toBe(true);
    expect(mixed.warnings.some((line) => line.includes('보조 인용'))).toBe(true);
  });

  test('과거력과 현재의 다른 증상이 수식어 하나만 겹치면 현재 발진 행을 살리지 않는다', () => {
    const caseSpans: SpanLike[] = [
      { spanId: 'S20', rawExcerpt: '과거력: 전신 발진 병력이 있었다.' },
      { spanId: 'S21', rawExcerpt: '현재 전신 쇠약이 확인되었다.' },
      { spanId: 'S22', rawExcerpt: '현재 전신에 발진이 발생하였다.' },
      { spanId: 'S23', rawExcerpt: '발진 및 가려움 없음.' },
      { spanId: 'S24', rawExcerpt: '과거력: 피부 가려움 병력.' },
      { spanId: 'S25', rawExcerpt: '현재 피부 건조가 관찰되었다.' },
    ];
    const caseAnnotations: AnnotationLike[] = [
      { spanId: 'S20', polarity: 'affirmed', temporality: 'historical', adminStatus: 'unknown' },
      { spanId: 'S21', polarity: 'affirmed', temporality: 'current', adminStatus: 'administered' },
      { spanId: 'S22', polarity: 'affirmed', temporality: 'current', adminStatus: 'administered' },
      { spanId: 'S23', polarity: 'negated', temporality: 'current', adminStatus: 'unknown' },
      { spanId: 'S24', polarity: 'affirmed', temporality: 'historical', adminStatus: 'unknown' },
      { spanId: 'S25', polarity: 'affirmed', temporality: 'current', adminStatus: 'administered' },
    ];
    const rowOf = (term: string, refs: string[]) => ({ term, evidenceSpans: refs.map((spanId) => ({ spanId })) });

    for (const term of ['전신 발진', '발진(전신)']) {
      const blocked = verifySpanConTextGuard({
        adrRows: [rowOf(term, ['S20', 'S21'])],
        spans: caseSpans,
        annotations: caseAnnotations,
      });
      expect(blocked.ok, term).toBe(false);
      expect(blocked.violations[0].details, term).toMatchObject({
        reason: 'mixed_without_support',
        inactiveSpanIds: ['S20'],
        unrelatedSpanIds: ['S21'],
      });
    }

    const sharedModifierOnly = verifySpanConTextGuard({
      adrRows: [rowOf('피부 가려움', ['S24', 'S25'])],
      spans: caseSpans,
      annotations: caseAnnotations,
    });
    expect(sharedModifierOnly.ok).toBe(false);
    expect(sharedModifierOnly.violations[0].details).toMatchObject({ reason: 'mixed_without_support' });

    const negatedOnlyMixed = verifySpanConTextGuard({
      adrRows: [rowOf('전신 발진', ['S23', 'S21'])],
      spans: [
        ...caseSpans,
        { spanId: 'S26', rawExcerpt: '전신 발진은 없었다.' },
      ],
      annotations: [
        ...caseAnnotations,
        { spanId: 'S26', polarity: 'negated', temporality: 'current', adminStatus: 'unknown' },
      ],
    });
    expect(negatedOnlyMixed.ok).toBe(false);
  });

  test('수식어가 달라도 핵심 증상이 맞는 현재 인용과 보조 과거력·부정 인용은 보존한다', () => {
    const caseSpans: SpanLike[] = [
      { spanId: 'S20', rawExcerpt: '과거력: 전신 발진 병력이 있었다.' },
      { spanId: 'S22', rawExcerpt: '현재 전신에 발진이 발생하였다.' },
      { spanId: 'S23', rawExcerpt: '발진 없음.' },
      { spanId: 'S27', rawExcerpt: '현재 피부 발진이 관찰되었다.' },
    ];
    const caseAnnotations: AnnotationLike[] = [
      { spanId: 'S20', polarity: 'affirmed', temporality: 'historical', adminStatus: 'unknown' },
      { spanId: 'S22', polarity: 'affirmed', temporality: 'current', adminStatus: 'administered' },
      { spanId: 'S23', polarity: 'negated', temporality: 'current', adminStatus: 'unknown' },
      { spanId: 'S27', polarity: 'affirmed', temporality: 'current', adminStatus: 'administered' },
    ];
    const result = verifySpanConTextGuard({
      adrRows: [
        { term: '전신 발진', evidenceSpans: [{ spanId: 'S22' }, { spanId: 'S20' }] },
        { term: '발진', evidenceSpans: [{ spanId: 'S27' }, { spanId: 'S23' }] },
      ],
      spans: caseSpans,
      annotations: caseAnnotations,
    });
    expect(result.ok).toBe(true);
    expect(result.violations).toEqual([]);
    const auxWarnings = result.warnings.filter((line) => line.includes('보조 인용'));
    expect(auxWarnings).toHaveLength(2);
    expect(auxWarnings.some((line) => line.includes('S20') && line.includes('과거력'))).toBe(true);
    expect(auxWarnings.some((line) => line.includes('S23') && line.includes('부정'))).toBe(true);
  });

  test('존재하지 않는 스팬과 인용 불일치는 그대로 오류로 차단한다', () => {
    const result = verifySpanConTextGuard({
      adrRows: [{
        term: '발진',
        evidenceSpans: [{ spanId: 'S0001', quote: '원문에 없는 문구' }, { spanId: 'S9999' }],
      }],
      spans,
      annotations,
    });
    expect(result.ok).toBe(false);
    expect(result.violations.some((item) => item.message.includes('S9999'))).toBe(true);
    expect(result.violations.some((item) => item.message.includes('일치하지 않습니다'))).toBe(true);
  });

});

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
  test('WHO 상향이 차단되어도 AI가 준 유효한 한국형·Naranjo 문항은 지우지 않는다', async () => {
    const c = notImprovedCase();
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

  test('확인 질문 상태(미상·보류·재개방·열림)가 쌍을 버리거나 근거 없는 상향을 되살리지 않는다', async () => {
    for (const status of ['deferred', 'open', 'reopened', 'unknown'] as const) {
      const c = notImprovedCase({
        editQuestionItems: [question({ status, slot: 'dechallenge' })],
      });
      const { korItems, naranjoItems } = aiChecklist(c);
      const result = await buildPairEvalsForCase(c, 'clinical', [{
        id: 'ai_probable',
        term: '발진', drug: '합성약 A', who: 'Probable (상당히 확실함)',
        kor: '7점 (Probable)', naranjo: '5점 (Probable)', korItems, naranjoItems,
        ctcae: 'CTCAE G2', sae: '비중대', outcome: '회복되지 않음',
      }]);
      expect(result).toHaveLength(1);
      expect(result[0].who, status).not.toMatch(/Probable|Certain/);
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
    expect(conflictAlternative.nonDrugExplain).toBeNull();
    expect(conflictAlternative.concomCanExplain).toBeNull();
  });

  test('재계산 뒤에도 등급·문항·의견 요약이 같은 판정을 가리키고 최초 차단 사유를 유지한다', async () => {
    vi.spyOn(tauriClinical, 'evaluateCausalitySafe').mockResolvedValue(null);
    const c = notImprovedCase();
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
});
