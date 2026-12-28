import { describe, expect, test } from 'vitest';
import { createBlankCase } from '../data/seedCases';
import { buildDefaultKorItems, deriveClinicalFacts } from '../domain/evalChecklist';
import { buildPairEvalsForCase } from '../workspace/pairEvaluation';
import { applyScopedAnswers } from '../workspace/clarificationApply';
import type { AdrCase, EditQuestionItem } from '../types/adr';

describe('C 후속 — 같은 약물 언급 안 함량·제형·등급 연결과 병용약 답변', () => {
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

  test('잠금 문항과 모순 비잠금 AI 문항이 함께 있고 남는 AI 문항이 없으면 규칙 출처로 표시한다', async () => {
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
