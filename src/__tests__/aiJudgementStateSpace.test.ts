import { describe, expect, test } from 'vitest';
import { runReview } from '../../evals/seriousness/harness';
import { createBlankCase, DEFAULT_REPORT_CONFIG } from '../data/seedCases';
import { KOR_CHECKLIST_LABELS, NARANJO_CHECKLIST_LABELS } from '../domain/causalityScoring';
import { representativePair, ruleOrigin } from '../domain/gradeStatus';
import type { AdrCase, PairEval, PolicyMode } from '../types/adr';
import { applyCaseCausalityFromFacts } from '../workspace/caseCausality';
import { buildKaersReportText } from '../workspace/kaersReportText';
import { buildPairEvalsForCase, replaceAiPairEvals } from '../workspace/pairEvaluation';
import { choosePairWho } from '../workspace/whoChoice';

/**
 * 약속: 잠금이 없으면 AI 등급을 그대로 보이고, 잠금이 있으면 잠금을 보인다. AI 원답은 바뀌지 않으며
 * 규칙 등급은 AI가 등급을 주지 않았을 때만 표시와 함께 보인다. 기대값은 입력만으로 정하고 앱 계산을 부르지 않는다.
 */
const GRADES = [
  'Certain (확실함)', 'Probable (상당히 확실함)', 'Possible (가능함)', 'Unlikely (가능성 적음)',
  'Conditional (평가곤란)', 'Unassessable (평가불가)', '',
] as const;
const ACTIONS = ['투여중지', '용량감소', '용량변경없음', '알 수 없음', ''] as const;
const OUTCOMES = ['회복됨', '회복중', '회복되지 않음', '알 수 없음', ''] as const;
const ONSETS = ['2026-02-20', '2026-03-04', ''] as const;
const RECHALLENGES = ['재투여함 - 이상사례 재발', '재투여함 - 재발하지 않음', '재투여하지 않음', '모름'] as const;
const EVALUATORS = ['none', 'lock', 'yes', 'no', 'unknown'] as const;
const LOCKED = 'Unlikely (가능성 적음)';
const KOR = [3, 3, 0, 2, 1, 3, 3, 0];
const NARANJO = [1, 2, 1, 2, 2, 0, 0, 0, 0, 1];

/** 표 요인 25행. 네 요인의 모든 두 값 조합이 한 번 이상 들어간다(아래에서 확인한다). */
const TABLE = ACTIONS.flatMap((action, i) => OUTCOMES.map((outcome, j) => ({
  action, outcome, onset: ONSETS[(i + 2 * j) % 3], rechallenge: RECHALLENGES[(i + j) % 4],
})));
type Row = (typeof TABLE)[number];

const items = (labels: readonly string[], scores: readonly number[]) =>
  labels.map((label, i) => ({ label, state: 'na' as const, score: scores[i], note: `합성 ${i + 1}` }));
const aiPair = (who: string) => ({
  term: '발진', drug: '합성약 A', who, kor: '미평가', naranjo: '미평가', ctcae: '미평가', sae: '비중대', outcome: '',
  korItems: items(KOR_CHECKLIST_LABELS, KOR), naranjoItems: items(NARANJO_CHECKLIST_LABELS, NARANJO),
});

function caseOf(row: Row, answer?: 'yes' | 'no' | 'unknown'): AdrCase {
  const value = { kind: 'dechallenge', value: answer };
  const question = answer && {
    id: 'q', question: '중단 후 호전?', slot: 'dechallenge', targetDrug: '합성약 A', targetAdr: '발진',
    status: answer === 'unknown' ? 'unknown' : 'answered',
    ...(answer === 'unknown' ? { options: [] } : { selectedOption: answer, answerValue: value, options: [{ value: answer, label: answer, structuredValue: value }] }),
  };
  return {
    ...createBlankCase(), id: 'space', isBlank: false, detail: '합성 기록.',
    adrRows: [{ term: '발진', meddra: '', startDate: row.onset, endDate: '', timeNote: '', outcome: row.outcome, sae: '비중대', action: '' }],
    suspectRows: [{
      drug: '합성약 A', kpicQuery: '', dose: '', doseNote: '', freq: '', interval: '', startDate: '2026-03-01', endDate: '',
      indication: '', meddraCode: '', action: row.action, rechallenge: row.rechallenge, lot: '',
    }],
    ...(question ? { editQuestionItems: [question] } : {}),
  } as unknown as AdrCase;
}
const scores = (list?: { score: number }[]) => list?.map((item) => item.score).join();

describe('AI 판단 보존: 상태 전수 확인', () => {
  test('표 행은 네 요인의 모든 두 값 조합을 담는다', () => {
    const factors = { action: ACTIONS, outcome: OUTCOMES, onset: ONSETS, rechallenge: RECHALLENGES } as const;
    const names = Object.keys(factors) as (keyof typeof factors)[];
    for (const [i, a] of names.entries()) {
      for (const b of names.slice(i + 1)) {
        expect(new Set(TABLE.map((row) => `${row[a]}|${row[b]}`)).size, `${a}×${b}`).toBe(factors[a].length * factors[b].length);
      }
    }
  });

  test('AI 등급 7 × 평가자 상태 5 × 표 25행에서 등급·원답·문항이 약속대로다', async () => {
    const broken: string[] = [];
    for (const grade of GRADES) {
      for (const evaluator of EVALUATORS) {
        const previous = evaluator === 'lock' ? [{ ...aiPair(''), id: 'old', who: LOCKED, whoLocked: true, korItems: undefined, naranjoItems: undefined }] : undefined;
        const incoming = replaceAiPairEvals([aiPair(grade)], previous);
        for (const row of TABLE) {
          const answer = evaluator === 'yes' || evaluator === 'no' || evaluator === 'unknown' ? evaluator : undefined;
          const [pair] = await buildPairEvalsForCase(caseOf(row, answer), 'clinical', incoming);
          // 평가자의 예·아니오 답은 한국형 2번을 정한다. Naranjo 3번은 특이 길항제 근거가 독립이므로 부정 답변만으로 AI +1을 지우지 않는다.
          const decided = evaluator === 'yes' || evaluator === 'no';
          const kor = KOR.map((score, i) => (decided && i === 1 ? (evaluator === 'yes' ? 3 : -2) : score));
          const naranjo = NARANJO.map((score, i) => (evaluator === 'yes' && i === 2 ? 1 : score));
          const shown = evaluator === 'lock' ? LOCKED : grade || pair.ruleWho;
          const ok = pair.who === shown
            && (pair.aiWho ?? '') === grade
            && Boolean(pair.ruleWho)
            && ruleOrigin(pair) === (!grade && evaluator !== 'lock' ? 'who' : '')
            && scores(pair.aiKorItems) === KOR.join() && scores(pair.aiNaranjoItems) === NARANJO.join()
            && scores(pair.korItems) === kor.join() && scores(pair.naranjoItems) === naranjo.join();
          if (!ok) broken.push(`${grade || '없음'}|${evaluator}|${Object.values(row).join('/')} → ${pair.who}`);
        }
      }
    }
    expect(broken.slice(0, 5), `${broken.length}건`).toEqual([]);
  });

  test('AI가 아무것도 주지 않으면 규칙 값이고 그렇게 표시한다', async () => {
    for (const row of TABLE) {
      const [pair] = await buildPairEvalsForCase(caseOf(row), 'clinical');
      expect([pair.who, pair.aiWho, ruleOrigin(pair)], Object.values(row).join('/')).toEqual([pair.ruleWho, undefined, 'all']);
    }
  });
});

describe('AI 판단 보존: 상태 전이', () => {
  const PROBABLE = GRADES[1];
  const row: Row = { action: '투여중지', outcome: '회복됨', onset: '2026-03-04', rechallenge: '모름' };
  const recalculate = (c: AdrCase, policy: PolicyMode = 'clinical') => applyCaseCausalityFromFacts(c, policy, DEFAULT_REPORT_CONFIG);
  const reply = (who: string) => `\`\`\`adr-update\n${JSON.stringify({
    adrRows: caseOf(row).adrRows, suspectRows: caseOf(row).suspectRows, concomRows: [], opinion: '합성 의견.',
    causality: { pairs: [aiPair(who)] },
  })}\n\`\`\``;
  const review = async (c: AdrCase, text: string) => (await runReview(c, async () => text))?.final;
  const only = (c: AdrCase): PairEval => c.evalSummary.pairEvals![0];

  test('잠금 → 재계산·방식 변경 → 늦은 답·실패한 답 → 해제 순서에서 잠금과 AI 원답이 지켜진다', async () => {
    const first = (await review(caseOf(row), reply(PROBABLE)))!;
    const locked = choosePairWho(first, only(first).id, LOCKED);
    const recalculated = await recalculate(locked);
    const strict = await recalculate(recalculated, 'strict');
    // 잠금 뒤에 도착한 다른 AI 답은 원답만 갱신한다.
    const late = (await review(strict, reply(GRADES[0])))!;
    // 읽지 못한 답은 결과를 만들지 않으므로 문서가 그대로 남는다.
    expect(await review(late, '죄송합니다. 다시 시도해 주세요.')).toBeUndefined();
    for (const next of [recalculated, strict, late]) {
      expect([only(next).who, only(next).whoLocked, next.evalSummary.who]).toEqual([LOCKED, true, LOCKED]);
    }
    expect([only(strict).aiWho, only(late).aiWho]).toEqual([PROBABLE, GRADES[0]]);
    const released = await recalculate(choosePairWho(late, only(late).id, null));
    expect([only(released).who, released.evalSummary.who]).toEqual([GRADES[0], GRADES[0]]);
  });

  test('다시 계산을 되풀이해도 결과가 같다', async () => {
    const first = (await review(caseOf(row), reply(PROBABLE)))!;
    const once = await recalculate(first);
    const twice = await recalculate(once);
    expect(twice.evalSummary.pairEvals).toEqual(once.evalSummary.pairEvals);
    expect(only(twice).who).toBe(PROBABLE);
  });
});

describe('AI 판단 보존: 사례 등급의 쌍은 복사 글에 있다', () => {
  const drugRow = (drug: string) => ({ ...caseOf(TABLE[0]).suspectRows[0], drug, action: '투여중지', rechallenge: '모름' });
  const reaction = (term: string) => ({ ...caseOf(TABLE[0]).adrRows[0], term, startDate: '2026-03-04', outcome: '회복됨' });
  /** 표의 모양: 의심약 0·1·2개(같은 약 두 행 포함)와 병용약, 이상반응 0·1·2건. */
  const TABLES = [['합성약 A'], ['합성약 A', '합성약 B'], ['합성약 A', '합성약 A'], []].flatMap((drugs) => [['발진'], ['발진', '두통'], []].map((terms) => ({ drugs, terms })));
  const NAMES = [
    ['발진', '합성약 A'], ['발진', '합성성분 에이'], ['발진', '합성약 Z'], ['간수치 상승', '합성약 A'], ['발진', '합성약 C'],
    ['발진', ''], ['피부 발진', '합성약 A'], ['발진', '합성약 A 100mg'], ['두드러기', '합성약 Z'],
  ] as const;
  const EDITS: ((c: AdrCase) => AdrCase)[] = [
    (c) => c,
    (c) => ({ ...c, adrRows: c.adrRows.slice(1) }),
    (c) => ({ ...c, suspectRows: [drugRow('합성약 D')] }),
    (c) => ({ ...c, concomRows: [] }),
  ];
  const recalculate = (c: AdrCase) => applyCaseCausalityFromFacts(c, 'clinical', DEFAULT_REPORT_CONFIG);

  test('표 모양 × AI 이름 × 표 AI 쌍 유무 × 표 수정', async () => {
    const broken: string[] = [];
    let fromPair = 0;
    for (const { drugs, terms } of TABLES) {
      for (const [term, drug] of NAMES) {
        for (const tableGrade of ['', GRADES[2]]) {
          const incoming = [{ ...aiPair(GRADES[0]), term, drug }, ...(tableGrade ? [aiPair(tableGrade)] : [])];
          const start = {
            ...caseOf(TABLE[0]), adrRows: terms.map(reaction), suspectRows: drugs.map(drugRow),
            concomRows: [{ ...drugRow('합성약 C'), note: '' }],
          } as unknown as AdrCase;
          const first = await recalculate({ ...start, evalSummary: { ...start.evalSummary, pairEvals: replaceAiPairEvals(incoming) } });
          for (const [edit, apply] of EDITS.entries()) {
            const c = edit === 0 ? first : await recalculate(apply(first));
            const pair = representativePair(c.evalSummary.pairEvals);
            if (!pair || c.evalSummary.who !== pair.who) continue;
            fromPair += 1;
            const line = `- ${pair.drug || '의심약 미지정'} — ${pair.term}: WHO-UMC ${pair.who}`;
            if (!buildKaersReportText(c).allText.includes(line)) broken.push(`${drugs.join('+')}|${terms.join('+')}|${term}/${drug}|${tableGrade}|수정${edit} → ${line}`);
          }
        }
      }
    }
    expect(broken.slice(0, 5), `${broken.length}건`).toEqual([]);
    expect(fromPair).toBeGreaterThan(400);
  });
});
