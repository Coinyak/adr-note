import { describe, expect, test } from 'vitest';
import { verifySpanConTextGuard } from '../domain/verification/spanGuard';
import type { AnnotationLike, SpanLike } from '../domain/verification/types';
import { createBlankCase } from '../data/seedCases';
import { buildDefaultKorItems, deriveClinicalFacts } from '../domain/evalChecklist';
import { buildPairEvalsForCase } from '../workspace/pairEvaluation';
import { applyScopedAnswers } from '../workspace/clarificationApply';
import type { AdrCase, EditQuestionItem } from '../types/adr';

type RowKind = 'suspect' | 'concom';

function drugGuard(
  rowKind: RowKind,
  drug: string,
  activeSpan: { id: string; text: string },
  inactiveSpan: { id: string; text: string } = { id: 'SCHED', text: `${drug} 예정 오더.` },
) {
  const spans: SpanLike[] = [
    { spanId: 'SCHED', rawExcerpt: inactiveSpan.text },
    { spanId: activeSpan.id, rawExcerpt: activeSpan.text },
  ];
  const annotations: AnnotationLike[] = [
    { spanId: 'SCHED', polarity: 'affirmed', temporality: 'scheduled_future', adminStatus: 'scheduled_future' },
    { spanId: activeSpan.id, polarity: 'affirmed', temporality: 'current', adminStatus: 'administered' },
  ];
  const row = { drug, evidenceSpans: [{ spanId: 'SCHED' }, { spanId: activeSpan.id }] };
  return verifySpanConTextGuard(rowKind === 'suspect'
    ? { suspectRows: [row], spans, annotations }
    : { concomRows: [row], spans, annotations });
}

describe('R08 — 제형·조사 결합 약물명 경계와 성분·제형·함량 구분', () => {
  test('제형 접미어와 조사가 붙어도 대상 약물명 지지를 인식한다', () => {
    for (const [rowKind, drug, text] of [
      ['suspect', '합성약', '합성약정을 투약함.'],
      ['suspect', '합성약', '합성약서방정으로 변경함.'],
      ['suspect', '합성약 A', '합성약 A를 투약함.'],
      ['concom', '합성약', '합성약정을 복용함.'],
    ] as const) {
      const result = drugGuard(rowKind, drug, { id: 'ACT', text });
      expect(result.ok, text).toBe(true);
      expect(result.violations, text).toEqual([]);
      expect(result.warnings.some((line) => line.includes('보조 인용')), text).toBe(true);
    }
  });

  test('유사 명칭·다른 성분·제형·함량은 구별하고 일치하는 현재 근거는 유지한다', () => {
    expect(drugGuard('suspect', '합성약 A', { id: 'ACT', text: '합성약 AB 10mg 투여함.' }).ok).toBe(false);
    expect(drugGuard('suspect', '합성약 AB', { id: 'ACT', text: '합성약 A 10mg 투여함.' }).ok).toBe(false);
    expect(drugGuard('suspect', '합성약 A', { id: 'ACT', text: '합성약 B 10mg 투여함.' }).ok).toBe(false);
    expect(drugGuard('suspect', '합성약 A 10mg', { id: 'ACT', text: '합성약 A 20mg 투여 시작.' }).ok).toBe(false);
    expect(drugGuard('suspect', '합성약 A 10mg', { id: 'ACT', text: '합성약 A 투여 시작.' }).ok).toBe(false);
    expect(drugGuard('suspect', '합성약 A 10mg', { id: 'ACT', text: '합성약 A 10mg 투여 시작.' }).ok).toBe(true);
    expect(drugGuard('suspect', '합성약 A 서방정', { id: 'ACT', text: '합성약 A 정제 투여 시작.' }).ok).toBe(false);
    expect(drugGuard('suspect', '합성약 A 서방정', { id: 'ACT', text: '합성약 A 서방정으로 투여 시작.' }).ok).toBe(true);
    expect(drugGuard('suspect', '합성약 A 서방정', { id: 'ACT', text: '합성약 A를 투여 시작.' }).ok).toBe(false);
  });
});

describe('R09 — 증상과 등급 근거 분리·안전한 보류', () => {
  const makeSpans = (currentText: string, historicalText = '과거 호중구감소증 Grade 3 병력이 있었다.') => {
    const spans: SpanLike[] = [
      { spanId: 'HIST', rawExcerpt: historicalText },
      { spanId: 'CUR', rawExcerpt: currentText },
    ];
    const annotations: AnnotationLike[] = [
      { spanId: 'HIST', polarity: 'affirmed', temporality: 'historical', adminStatus: 'unknown' },
      { spanId: 'CUR', polarity: 'affirmed', temporality: 'current', adminStatus: 'administered' },
    ];
    return { spans, annotations };
  };

  test('과거력과 현재 인용이 모두 증상과 등급을 뒷받침하면 Grade 3·G3·괄호형을 유지한다', () => {
    for (const term of ['호중구감소증 Grade 3', '호중구감소증 G3', '호중구감소증 (Grade 3)']) {
      const current = term.includes('G3') && !term.includes('Grade')
        ? '현재 호중구감소증 G3 확인.'
        : term.includes('(')
          ? '현재 호중구감소증(Grade 3) 확인.'
          : '현재 호중구감소증 Grade 3 확인.';
      const { spans, annotations } = makeSpans(current);
      const result = verifySpanConTextGuard({
        adrRows: [{ term, evidenceSpans: [{ spanId: 'HIST' }, { spanId: 'CUR' }] }],
        spans,
        annotations,
      });
      expect(result.ok, term).toBe(true);
      expect(result.violations, term).toEqual([]);
      expect(result.warnings.some((line) => line.includes('보조 인용')), term).toBe(true);
    }
  });

  test('현재 인용에 증상만 있으면 과거 등급을 승격하지 않고 후보를 보류한다', () => {
    for (const term of ['호중구감소증 Grade 3', '호중구감소증 G3', '호중구감소증 (Grade 3)']) {
      const { spans, annotations } = makeSpans('현재 호중구감소증이 발생하였다.');
      const result = verifySpanConTextGuard({
        adrRows: [{ term, evidenceSpans: [{ spanId: 'HIST' }, { spanId: 'CUR' }] }],
        spans,
        annotations,
      });
      expect(result.ok, term).toBe(false);
      expect(result.violations[0].details, term).toMatchObject({
        reason: 'mixed_without_support',
        inactiveSpanIds: ['HIST'],
        unrelatedSpanIds: ['CUR'],
      });
      expect(result.violations[0].message, term).toContain('등급');
      expect(result.warnings.some((line) => line.includes('CUR') || line.includes('등급')), term).toBe(true);
    }
  });

  test('과거 인용이 없어도 현재 증상만으로 등급이 붙은 행을 확정하지 않으며 상승·3일째만으로 증상을 인정하지 않는다', () => {
    const spans: SpanLike[] = [
      { spanId: 'CUR', rawExcerpt: '현재 호중구감소증이 발생하였다.' },
      { spanId: 'DAY', rawExcerpt: '현재 3일째 두통이 있다.' },
      { spanId: 'UP', rawExcerpt: '현재 AST 상승이 확인되었다.' },
    ];
    const annotations: AnnotationLike[] = [
      { spanId: 'CUR', polarity: 'affirmed', temporality: 'current', adminStatus: 'administered' },
      { spanId: 'DAY', polarity: 'affirmed', temporality: 'current', adminStatus: 'administered' },
      { spanId: 'UP', polarity: 'affirmed', temporality: 'current', adminStatus: 'administered' },
    ];
    const symptomOnly = verifySpanConTextGuard({
      adrRows: [{ term: '호중구감소증 Grade 3', evidenceSpans: [{ spanId: 'CUR' }] }],
      spans,
      annotations,
    });
    expect(symptomOnly.ok).toBe(false);
    expect(symptomOnly.violations[0].details).toMatchObject({ reason: 'grade_unconfirmed' });

    for (const [term, spanId] of [['호중구감소증 G3', 'DAY'], ['호중구감소증 (Grade 3)', 'UP']] as const) {
      const result = verifySpanConTextGuard({
        adrRows: [{ term, evidenceSpans: [{ spanId }] }],
        spans,
        annotations,
      });
      expect(result.ok, term).toBe(false);
    }
  });

  test('현재 인용이 증상과 등급 근거를 함께 담으면 과거력 없이도 인정한다', () => {
    const spans: SpanLike[] = [
      { spanId: 'CUR', rawExcerpt: '현재 호중구감소증 발생, CTCAE Grade 3 확인.' },
    ];
    const annotations: AnnotationLike[] = [
      { spanId: 'CUR', polarity: 'affirmed', temporality: 'current', adminStatus: 'administered' },
    ];
    const result = verifySpanConTextGuard({
      adrRows: [{ term: '호중구감소증 Grade 3', evidenceSpans: [{ spanId: 'CUR' }] }],
      spans,
      annotations,
    });
    expect(result.ok).toBe(true);
    expect(result.violations).toEqual([]);
  });
});


describe('C 후속 — 같은 약물 언급 안 함량·제형·등급 연결과 병용약 답변', () => {
  test('복합 함량의 모든 성분과 다른 약물의 함량·제형을 구분한다', () => {
    expect(drugGuard('suspect', '합성약 A 10mg/20mg', { id: 'ACT', text: '합성약 A 10mg/20mg 투여함.' }).ok).toBe(true);
    expect(drugGuard('suspect', '합성약 A 10mg/20mg', { id: 'ACT', text: '합성약 A 10mg/40mg 투여함.' }).ok).toBe(false);
    expect(drugGuard('suspect', '합성약 A 10mg', { id: 'ACT', text: '합성약 A 20mg, 합성약 B 10mg 투여함.' }).ok).toBe(false);
    expect(drugGuard('suspect', '합성약 A 10mg', { id: 'ACT', text: '합성약 A 10mg, 합성약 B 20mg 투여함.' }).ok).toBe(true);
    expect(drugGuard('suspect', '합성약 A 서방정', { id: 'ACT', text: '합성약 A 정제, 합성약 B 서방정 투여함.' }).ok).toBe(false);
    expect(drugGuard('suspect', '합성약 A 서방정', { id: 'ACT', text: '합성약 A 서방정, 합성약 B 정제 투여함.' }).ok).toBe(true);
  });

  test('등급은 대상 증상과 같은 절에서 확인된 경우에만 인정한다', () => {
    const spans: SpanLike[] = [
      { spanId: 'HIST', rawExcerpt: '과거 호중구감소증 Grade 3 병력이 있었다.' },
      { spanId: 'CUR', rawExcerpt: '현재 호중구감소증은 등급 미상이다. 두통은 Grade 3이다.' },
      { spanId: 'OK', rawExcerpt: '현재 호중구감소증 Grade 3 확인.' },
    ];
    const annotations: AnnotationLike[] = [
      { spanId: 'HIST', polarity: 'affirmed', temporality: 'historical', adminStatus: 'unknown' },
      { spanId: 'CUR', polarity: 'affirmed', temporality: 'current', adminStatus: 'administered' },
      { spanId: 'OK', polarity: 'affirmed', temporality: 'current', adminStatus: 'administered' },
    ];
    const mixed = verifySpanConTextGuard({
      adrRows: [{ term: '호중구감소증 Grade 3', evidenceSpans: [{ spanId: 'HIST' }, { spanId: 'CUR' }] }],
      spans,
      annotations,
    });
    expect(mixed.ok).toBe(false);
    expect(mixed.violations[0].details).toMatchObject({ reason: 'mixed_without_support', inactiveSpanIds: ['HIST'], unrelatedSpanIds: ['CUR'] });
    const valid = verifySpanConTextGuard({
      adrRows: [{ term: '호중구감소증 Grade 3', evidenceSpans: [{ spanId: 'CUR' }, { spanId: 'OK' }] }],
      spans,
      annotations,
    });
    expect(valid.ok).toBe(true);
  });

  test('병용약 대상 확인 답변도 해당 쌍의 사실에 반영하고 미답변·미상은 초기화한다', () => {
    const base = createBlankCase();
    const c: AdrCase = {
      ...base,
      id: 'concom_answer',
      isBlank: false,
      detail: '합성약 A 투여 후 발진. 합성약 B 병용.',
      adrRows: [{ term: '발진', meddra: '', startDate: '', endDate: '', timeNote: '', outcome: '회복됨', sae: '비중대', action: '' }],
      suspectRows: [{ drug: '합성약 A', kpicQuery: '', dose: '1', doseNote: '', freq: '1', interval: '1', startDate: '', endDate: '', indication: '', meddraCode: '', action: '', rechallenge: '', lot: '' }],
      concomRows: [{ drug: '합성약 B', kpicQuery: '', dose: '1', doseNote: '', freq: '1', interval: '1', startDate: '', endDate: '', indication: '', meddraCode: '', action: '용량변경없음', note: '' }],
    };
    const answer = (status: EditQuestionItem['status']): EditQuestionItem => ({
      id: `q_${status}`, question: '중단 후 호전?', slot: 'dechallenge', status,
      targetDrug: '합성약 B', targetAdr: '발진',
      selectedOption: '예', answerValue: { kind: 'dechallenge', value: 'yes' },
      options: [{ label: '예', value: '예', structuredValue: { kind: 'dechallenge', value: 'yes' } }],
    } as EditQuestionItem);
    const answered = applyScopedAnswers({ ...c, editQuestionItems: [answer('answered')] }, '합성약 B', '발진', { dechallengeImproved: false });
    expect(answered.dechallengeImproved).toBe(true);
    const open = applyScopedAnswers({ ...c, editQuestionItems: [answer('open')] }, '합성약 B', '발진', { dechallengeImproved: true });
    expect(open.dechallengeImproved).toBeNull();
  });

  test('잠금 문항과 모순 비잠금 AI 문항이 함께 있고 비잠금이 모두 제외되면 규칙 출처로 표시한다', async () => {
    const base = createBlankCase();
    const c: AdrCase = {
      ...base,
      id: 'mixed_locked_source',
      isBlank: false,
      detail: '합성약 A 투여 후 발진이 발생했고 중단 후에도 발진이 지속되었다.',
      adrRows: [{ term: '발진', meddra: '', startDate: '2026-01-02', endDate: '', timeNote: '', outcome: '회복되지 않음', sae: '비중대', action: '' }],
      suspectRows: [{ drug: '합성약 A', kpicQuery: '', dose: '1', doseNote: '', freq: '1', interval: '1', startDate: '2026-01-01', endDate: '', indication: '', meddraCode: '', action: '투여중지', rechallenge: '모름', lot: '' }],
      editQuestionItems: [{
        id: 'q_dechallenge_no', question: '중단 후 호전?', slot: 'dechallenge', status: 'answered',
        targetDrug: '합성약 A', targetAdr: '발진',
        selectedOption: '아니오', answerValue: { kind: 'dechallenge', value: 'no' },
        options: [{ label: '아니오', value: '아니오', structuredValue: { kind: 'dechallenge', value: 'no' } }],
      } as EditQuestionItem],
    };
    const facts = deriveClinicalFacts(c)!;
    const locked = { label: '2. 감량 또는 중단', state: 'no' as const, score: -2, note: '사용자 잠금', locked: true };
    const contradictoryItem = {
      ...buildDefaultKorItems(facts, c)[1],
      state: 'ok' as const, score: 3, note: '중단 후 호전 확인(모순)', locked: false,
    };
    const result = await buildPairEvalsForCase(c, 'clinical', [{
      id: 'ai_mixed_locked', term: '발진', drug: '합성약 A', who: '', kor: '6점 (Probable)', naranjo: '',
      korItems: [locked, contradictoryItem], naranjoItems: [],
      ctcae: '', sae: '비중대', outcome: '회복되지 않음',
    }]);
    const pair = result[0];
    expect(pair.korItems?.find((item) => item.label.startsWith('2.'))).toMatchObject({ locked: true, score: -2, note: '사용자 잠금' });
    expect(pair.korItems?.some((item) => item.note === '중단 후 호전 확인(모순)')).toBe(false);
    expect(pair.source).toBe('rule');
  });
});
