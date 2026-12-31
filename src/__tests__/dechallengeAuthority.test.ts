import { describe, expect, test } from 'vitest';
import { createBlankCase } from '../data/seedCases';
import { KOR_CHECKLIST_LABELS, NARANJO_CHECKLIST_LABELS } from '../domain/causalityScoring';
import type { AdrCase, CausalityChecklistItem, EditQuestionItem } from '../types/adr';
import { buildPairEvalsForCase } from '../workspace/pairEvaluation';

/** 한국형 2번과 Naranjo 3번(중단 후 호전)을 누가 정하는지 확인한다. */
const caseOf = (outcome: string, editQuestionItems: EditQuestionItem[] = []): AdrCase => ({
  ...createBlankCase(), id: 'synth_dechallenge', isBlank: false, editQuestionItems,
  detail: '2026-12-01 합성약 A 복용 시작. 2026-12-04 발진이 발생하여 중단하였으나 악화되었고, 스테로이드를 투여한 뒤 회복되었다.',
  adrRows: [{ term: '발진', meddra: '', startDate: '2026-12-04', endDate: '', timeNote: '', outcome, sae: '비중대', action: '스테로이드 투여' }],
  suspectRows: [{ ...createBlankCase().suspectRows[0], drug: '합성약 A', startDate: '2026-12-01', action: '투여중지', rechallenge: '모름' }],
});
const itemsWith = (labels: readonly string[], slot: number, score: number): CausalityChecklistItem[] => labels.map((label, index) => ({
  label, state: index === slot && score > 0 ? 'ok' : 'na', score: index === slot ? score : 0, note: '합성 판단',
}));
const scoresOf = async (c: AdrCase, ai?: { kor: number; naranjo: number }) => {
  const [pair] = await buildPairEvalsForCase(c, 'clinical', ai && [{
    id: 'ai', term: '발진', drug: '합성약 A', who: 'Possible (가능함)', kor: '미평가', naranjo: '미평가', ctcae: '미평가',
    sae: '비중대', outcome: c.adrRows[0].outcome,
    korItems: itemsWith(KOR_CHECKLIST_LABELS, 1, ai.kor), naranjoItems: itemsWith(NARANJO_CHECKLIST_LABELS, 2, ai.naranjo),
  }]);
  return [pair.korItems?.[1].score, pair.naranjoItems?.[2].score];
};
const answered = (value: 'yes' | 'no'): EditQuestionItem => {
  const answerValue = { kind: 'dechallenge' as const, value };
  return {
    id: `q_${value}`, question: '중단 후 호전되었나요?', slot: 'dechallenge', status: 'answered', targetDrug: '합성약 A', targetAdr: '발진',
    selectedOption: value, answerValue, options: [{ label: value, value, structuredValue: answerValue }],
  } as EditQuestionItem;
};

describe('중단 후 호전 점수', () => {
  test('표에 투여중지와 회복이 있어도, 다른 치료 뒤 회복이라고 본 AI의 0점을 덮지 않는다', async () => {
    expect(await scoresOf(caseOf('회복됨'), { kor: 0, naranjo: 0 })).toEqual([0, 0]);
    expect(await scoresOf(caseOf('회복됨'), { kor: 3, naranjo: 1 })).toEqual([3, 1]);
  });

  test('평가자가 확인 질문에 답한 값은 K2·긍정 N3에서 AI보다 우선하고, 부정 답변은 독립 길항제 근거 N3=+1을 보존한다', async () => {
    expect(await scoresOf(caseOf('회복됨', [answered('yes')]), { kor: 0, naranjo: 0 })).toEqual([3, 1]);
    expect(await scoresOf(caseOf('회복됨', [answered('no')]), { kor: 3, naranjo: 1 })).toEqual([-2, 1]);
    expect(await scoresOf(caseOf('회복됨', [answered('no')]))).toEqual([-2, 0]);
  });

  test('표에 회복되지 않았다고만 적혀 있으면 AI +3을 보존하고 안내하며, 평가자가 아니오로 답하면 K2는 -2로 내리고 독립 N3=+1은 보존한다', async () => {
    const [preserved] = await buildPairEvalsForCase(caseOf('회복되지 않음'), 'clinical', [{
      id: 'ai', term: '발진', drug: '합성약 A', who: 'Possible (가능함)', kor: '미평가', naranjo: '미평가', ctcae: '미평가',
      sae: '비중대', outcome: '회복되지 않음',
      korItems: itemsWith(KOR_CHECKLIST_LABELS, 1, 3), naranjoItems: itemsWith(NARANJO_CHECKLIST_LABELS, 2, 1),
    }]);
    expect([preserved.korItems?.[1].score, preserved.naranjoItems?.[2].score]).toEqual([3, 1]);
    expect(preserved.gradeConflict).toContain('표 결과(미회복)와 AI 호전 점수 충돌');
    expect(await scoresOf(caseOf('회복되지 않음', [answered('no')]), { kor: 3, naranjo: 1 })).toEqual([-2, 1]);
  });

  test('AI 문항이 없으면 표의 최종 결과(회복됨)만으로 중단 후 호전 점수를 만들지 않는다', async () => {
    expect(await scoresOf(caseOf('회복됨'))).toEqual([0, 0]);
  });
});
