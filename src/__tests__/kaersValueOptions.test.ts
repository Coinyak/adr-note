import { describe, expect, test } from 'vitest';
import {
  KAERS_DRUG_ACTIONS,
  KAERS_OUTCOMES,
  KAERS_RECHALLENGE_OPTS,
  KAERS_SAE_OPTS,
} from '../constants/kaers';
import { SERIOUSNESS_CRITERIA_RULE } from '../constants/ctcaeGuideline';
import { createBlankCase, DEFAULT_REPORT_CONFIG } from '../data/seedCases';
import { parseAdrUpdateResponse } from '../domain/adrUpdate';
import { NARANJO_CHECKLIST_LABELS } from '../domain/causalityScoring';
import type { AdrCase, AdrRow, CausalityChecklistItem, SuspectRow } from '../types/adr';
import { buildReportSystemPrompt } from '../utils/chatPrompt';
import { buildStepAPrompt } from '../utils/promptStages';
import { buildTargetedRepairPrompt } from '../workspace/ai/targetedRepair';
import { buildPairEvalsForCase } from '../workspace/pairEvaluation';
import { applyReviewResponse } from '../workspace/reviewResult';

const adrRow = (patch: Partial<AdrRow>): AdrRow => ({
  term: '발진', meddra: '', startDate: '', endDate: '', timeNote: '', outcome: '', sae: '', action: '', ...patch,
});
const suspectRow = (patch: Partial<SuspectRow>): SuspectRow => ({
  drug: '합성약 A', kpicQuery: '', dose: '', doseNote: '', freq: '', interval: '', startDate: '', endDate: '',
  indication: '', meddraCode: '', action: '', rechallenge: '', lot: '', ...patch,
});

function parse(data: Record<string, unknown>) {
  const parsed = parseAdrUpdateResponse(`\`\`\`adr-update\n${JSON.stringify(data)}\n\`\`\``);
  if (!parsed.ok) throw new Error('합성 응답을 읽지 못했습니다.');
  return parsed;
}
const outcomeOf = (outcome: string) => {
  const parsed = parse({ adrRows: [{ term: '발진', outcome }] });
  return { value: parsed.data.adrRows?.[0].outcome, warnings: parsed.warnings };
};
const drugOf = (patch: Record<string, string>) => {
  const parsed = parse({ suspectRows: [{ drug: '합성약 A', ...patch }] });
  return { row: parsed.data.suspectRows?.[0], warnings: parsed.warnings };
};

describe('AI가 문장으로 답한 값의 뜻을 추측하지 않는다', () => {
  test.each(['회복 여부 불명', '회복 여부 알 수 없음', '호전 여부 불명', '후유증 없음', '사망하지 않음', '비치명적'])(
    '결과 "%s"는 비워 두고 원래 문구로 확인을 부탁한다', (phrase) => {
      const { value, warnings } = outcomeOf(phrase);
      expect(value).toBe('');
      expect(warnings.join()).toContain(phrase);
    },
  );

  test.each(['중단 여부 불명', '중단하지 않음', '중단 없이 계속 투여', '감량하지 않음', '유지하지 않고 중단'])(
    '조치 "%s"는 알 수 없음으로 두고 확인을 부탁한다', (phrase) => {
      const { row, warnings } = drugOf({ action: phrase });
      expect(row?.action).toBe('알 수 없음');
      expect(warnings.join()).toContain(phrase);
    },
  );

  test.each(['재발 여부 불명', '재투여했으나 재발 여부 기록 없음', '재발 여부 확인되지 않음', '재발하지 않음'])(
    '재투여 "%s"를 재발로 바꾸지 않는다', (phrase) => {
      const { row, warnings } = drugOf({ rechallenge: phrase });
      expect(row?.rechallenge).toBe('모름');
      expect(warnings.join()).toContain(phrase);
    },
  );
});

describe('선택지와 같은 값은 그대로 받는다', () => {
  test('공식 선택지는 모두 경고 없이 같은 값으로 남는다', () => {
    for (const option of KAERS_OUTCOMES) expect(outcomeOf(option)).toEqual({ value: option, warnings: [] });
    for (const option of KAERS_DRUG_ACTIONS) expect(drugOf({ action: option })).toMatchObject({ row: { action: option }, warnings: [] });
    for (const option of KAERS_RECHALLENGE_OPTS) expect(drugOf({ rechallenge: option })).toMatchObject({ row: { rechallenge: option }, warnings: [] });
  });

  test('띄어쓰기·하이픈 차이와 뒤에 붙인 괄호 설명만 흡수한다', () => {
    expect(outcomeOf('회복 중 (11/24 발진 감소)').value).toBe('회복중');
    expect(drugOf({ action: '투여 중지' }).row?.action).toBe('투여중지');
    expect(drugOf({ action: '중단(피로감)' }).row?.action).toBe('투여중지');
    expect(drugOf({ rechallenge: '재투여함-결과모름' }).row?.rechallenge).toBe('재투여함 - 결과 모름');
  });
});

describe('짧은 원문·긴 원문·재작성 요청이 같은 선택지를 AI에게 알려 준다', () => {
  const prompts: Array<[string, string]> = [
    ['짧은 원문', buildReportSystemPrompt({
      history: '', scope: 'review', reportConfig: DEFAULT_REPORT_CONFIG, userRefs: [], pathBCases: [],
      curCase: createBlankCase(),
    })],
    ['긴 원문', buildStepAPrompt({ spans: [], annotations: [] })],
    ['재작성', buildTargetedRepairPrompt({
      stage: 'A', violations: [], rows: { adrRows: [], suspectRows: [], concomRows: [] },
    } as unknown as Parameters<typeof buildTargetedRepairPrompt>[0])],
  ];
  test.each(prompts)('%s', (_name, prompt) => {
    for (const options of [KAERS_OUTCOMES, KAERS_SAE_OPTS, KAERS_DRUG_ACTIONS, KAERS_RECHALLENGE_OPTS]) {
      expect(prompt).toContain(options.join('|'));
    }
  });

  test('긴 원문에도 중대성 기준을 알려 주고, 이상반응 처치 칸에는 조치 선택지를 쓰지 않게 한다', () => {
    expect(prompts[1][1]).toContain(SERIOUSNESS_CRITERIA_RULE);
    expect(prompts[1][1]).toContain('adrRows.action은 이상반응에 한 처치');
    const row = parse({ adrRows: [{ term: '발진', action: '합성약 A 중단 후 항히스타민제 투여' }] }).data.adrRows?.[0];
    expect(row?.action).toBe('합성약 A 중단 후 항히스타민제 투여');
  });
});

test('추측하지 않은 값은 리뷰 안내에 나오고 평가자가 표에 적은 값은 유지된다', () => {
  const source: AdrCase = {
    ...createBlankCase(), id: 'synth_value_options', isBlank: false,
    detail: '합성약 A 투여 후 발진이 발생하였고 이후 다시 투여하였다.',
    adrRows: [adrRow({ outcome: '회복중' })],
    suspectRows: [suspectRow({ rechallenge: '재투여함 - 재발 안됨' })],
  };
  const review = applyReviewResponse(source, parse({
    adrRows: [{ term: '발진', outcome: '회복 여부 불명' }],
    suspectRows: [{ drug: '합성약 A', action: '중단 여부 불명', rechallenge: '재발 여부 불명' }],
    concomRows: [{ drug: '합성약 B', action: '중단 여부 불명' }],
  }));
  expect(review.working.adrRows[0].outcome).toBe('회복중');
  expect(review.working.suspectRows[0].rechallenge).toBe('재투여함 - 재발 안됨');
  const notices = review.guardrailWarnings.join('\n');
  expect(notices).toContain('이상반응 "발진" 회복여부("회복 여부 불명") 확인 필요');
  expect(notices).toContain('의심약 "합성약 A" 투여 조치("중단 여부 불명") 확인 필요');
  expect(notices).toContain('의심약 "합성약 A" 재투여 여부("재발 여부 불명") 확인 필요');
  expect(notices).toContain('병용약 "합성약 B" 투여 조치("중단 여부 불명") 확인 필요');
});

describe('Naranjo 10번(객관적 증거)', () => {
  const caseWith = (extra: string): AdrCase => ({
    ...createBlankCase(), id: 'synth_objective', isBlank: false,
    detail: `2026-11-01 합성약 A를 시작했다. 2026-11-03 피로감을 호소했다. ${extra}`,
    adrRows: [adrRow({ term: '피로감', startDate: '2026-11-03', outcome: '알 수 없음', sae: '비중대' })],
    suspectRows: [suspectRow({ startDate: '2026-11-01' })],
  });
  const q10 = async (extra: string, aiScore?: number) => {
    const items: CausalityChecklistItem[] | undefined = aiScore === undefined ? undefined
      : NARANJO_CHECKLIST_LABELS.map((label, index) => {
        const score = index === 9 ? aiScore : 0;
        return { label, state: score > 0 ? 'ok' : 'na', score, note: '합성 판단' } as CausalityChecklistItem;
      });
    const [pair] = await buildPairEvalsForCase(caseWith(extra), 'clinical', items ? [{
      id: 'ai', term: '피로감', drug: '합성약 A', who: 'Possible (가능함)', kor: '미평가', naranjo: '미평가',
      ctcae: '미평가', sae: '비중대', outcome: '알 수 없음', naranjoItems: items,
    }] : []);
    return pair.naranjoItems?.[9].score;
  };

  test.each(['ECG: stable.', '혈압 120/80 mmHg.', '갑상선 초음파에서 결절이 보였다.'])(
    '이 반응과 무관한 "%s"만으로 점수를 주지 않는다', async (record) => {
      expect(await q10(record)).toBe(0);
      expect(await q10(record, 0)).toBe(0);
    },
  );

  test('이 반응을 가리키는 측정 기록은 규칙 계산에서 인정하고 AI의 판단은 덮어쓰지 않는다', async () => {
    const linked = '피로감 당시 CK 상승이 확인되었다.';
    expect(await q10(linked)).toBe(1);
    expect(await q10(linked, 0)).toBe(0);
    expect(await q10('', 1)).toBe(1);
  });
});
