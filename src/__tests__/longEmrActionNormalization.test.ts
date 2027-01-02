import { describe, expect, test } from 'vitest';
import { createBlankCase, DEFAULT_REPORT_CONFIG } from '../data/seedCases';
import { parseAdrUpdateResponse } from '../domain/adrUpdate';
import { KOR_CHECKLIST_LABELS, NARANJO_CHECKLIST_LABELS } from '../domain/causalityScoring';
import { indexEmrLocal } from '../domain/emrIndex';
import { gradeRecheckTargets } from '../workspace/ai/gradeRecheck';
import { runLongEmrPipeline } from '../workspace/ai/longEmrPipeline';
import { normalizeStepAExtraction } from '../workspace/ai/longEmrPipelineSupport';

const checklist = (labels: readonly string[], scores: Record<number, number>) =>
  labels.map((label, idx) => ({
    label,
    state: (scores[idx + 1] ?? 0) > 0 ? ('ok' as const) : ('na' as const),
    score: scores[idx + 1] ?? 0,
    note: '합성',
  }));

const fillerVisit = (i: number) =>
  `2024-02-01 외래 ${i}번째 정기 방문.\nS) 특이 불편 없음.\nO) BP 118/74 HR 70.\nP) 기존 약 유지.`;

const makeLongRaw = (core: string) =>
  `${Array.from({ length: 140 }, (_, i) => fillerVisit(i)).join('\n\n')}\n\n${core}`;

async function runLongActionNormCase(action: string, kor2: number, nar3: number) {
  const core = '2026-03-11 가상약 시트러스 20mg 투여 시작. 2026-03-14 두드러기 발생. 2026-03-17 가상약 시트러스 중단.';
  const raw = makeLongRaw(core);
  const doc = indexEmrLocal(raw, 'long_action_norm_case');
  expect(doc.spans.length).toBeGreaterThan(1);
  const stages: string[] = [];

  const out = await runLongEmrPipeline({
    caseId: 'long_action_norm_case',
    rawEmr: raw,
    spans: doc.spans,
    annotations: doc.annotations,
    reportConfig: DEFAULT_REPORT_CONFIG,
    policy: 'clinical',
    enableChunkMap: false,
    evaluator: createBlankCase(),
    callAi: async (_prompt, meta) => {
      stages.push(meta.stage);
      if (meta.stage === 'extract') {
        return JSON.stringify({
          adrRows: [{ term: '두드러기', startDate: '2026-03-14', endDate: '', outcome: '호전', sae: '비중대', action: '' }],
          suspectRows: [{ drug: '가상약 시트러스', startDate: '2026-03-11', endDate: '2026-03-17', action, rechallenge: '미시행' }],
          concomRows: [],
        });
      }
      if (meta.stage === 'opinion') {
        return JSON.stringify({
          pairs: [{
            term: '두드러기',
            drug: '가상약 시트러스',
            who: 'Probable (상당히 확실함)',
            korItems: checklist(KOR_CHECKLIST_LABELS, { 1: 3, 2: kor2, 4: 2, 5: 1 }),
            naranjoItems: checklist(NARANJO_CHECKLIST_LABELS, { 2: 2, 3: nar3 }),
          }],
          who: 'Probable (상당히 확실함)',
          opinion: '가상약 시트러스 투여 후 두드러기가 발생하여 중단하였으며 WHO-UMC Probable로 판단한다.',
        });
      }
      if (meta.stage === 'recheck') {
        return JSON.stringify({ check: '중단 후 경과 문항 불일치 확인', who: 'Probable' });
      }
      return '{}';
    },
  });

  return { out, stages };
}

describe('장문 Step A 조치 정규화 및 불필요한 재확인 방지 (Part B)', () => {
  test('Step A가 별칭 "중단"을 반환해도 "투여중지"로 정규화되고 불필요한 재확인이 실행되지 않는다', async () => {
    const { out, stages } = await runLongActionNormCase('중단', 3, 1);
    expect(out.rows.suspectRows[0].action).toBe('투여중지');
    expect(out.rows.suspectRows[0].rechallenge).toBe('재투여하지 않음');
    expect(out.rows.adrRows[0].outcome).toBe('회복중');
    expect(stages).not.toContain('recheck');
  });

  test('표준 표기 "투여중지"와 일관된 문항 점수(kor2 +3, nar3 +1)는 재확인이 실행되지 않는다', async () => {
    const { out, stages } = await runLongActionNormCase('투여중지', 3, 1);
    expect(out.rows.suspectRows[0].action).toBe('투여중지');
    expect(stages).not.toContain('recheck');
  });

  test('대조군: "투여중지" 표기가 정상일 때 정당한 척도 차이(kor2 +3, nar3 0)는 재확인하지 않고, S1(kor2 0, nar3 0)은 재확인한다', async () => {
    const { out: diffOut, stages: diffStages } = await runLongActionNormCase('투여중지', 3, 0);
    expect(diffOut.rows.suspectRows[0].action).toBe('투여중지');
    expect(diffStages).not.toContain('recheck');

    const { out: s1Out, stages: s1Stages } = await runLongActionNormCase('투여중지', 0, 0);
    expect(s1Out.rows.suspectRows[0].action).toBe('투여중지');
    expect(s1Stages).toContain('recheck');
  });

  test('단문과 장문의 동일 입력("중단", "감량", "유지", "외래 추시 후 결정")은 동일한 조치 값과 재확인 결과를 낸다', () => {
    for (const [rawAction, expectedAction, expectRecheck] of [
      ['중단', '투여중지', false],
      ['감량', '용량감소', false],
      ['유지', '용량변경없음', true],
      ['', '알 수 없음', true],
      ['외래 추시 후 결정', '외래 추시 후 결정', true],
    ] as const) {
      const payload = {
        adrRows: [{ term: '두드러기', startDate: '2026-03-14', outcome: '알 수 없음', sae: '비중대' }],
        suspectRows: [{ drug: '가상약 시트러스', startDate: '2026-03-11', action: rawAction }],
        concomRows: [],
      };
      const shortParsed = parseAdrUpdateResponse(`\`\`\`adr-update\n${JSON.stringify(payload)}\n\`\`\``);
      expect(shortParsed.ok).toBe(true);
      const longRows = normalizeStepAExtraction(payload);
      expect(longRows.suspectRows[0].action).toBe(expectedAction);
      expect(longRows.suspectRows[0].action).toBe(shortParsed.ok ? shortParsed.data.suspectRows?.[0].action : '');

      const pair = {
        term: '두드러기',
        drug: '가상약 시트러스',
        who: 'Probable',
        korItems: checklist(KOR_CHECKLIST_LABELS, { 1: 3, 2: 3, 4: 2, 5: 1 }),
        naranjoItems: checklist(NARANJO_CHECKLIST_LABELS, { 2: 2, 3: 1 }),
      };
      const targets = gradeRecheckTargets({
        pairs: [pair],
        who: 'Probable',
        opinion: '가상약 시트러스 두드러기 WHO-UMC Probable.',
        rows: {
          adrRows: longRows.adrRows,
          suspectRows: longRows.suspectRows,
          concomRows: longRows.concomRows,
        },
        evaluator: createBlankCase(),
      });
      expect(targets.length > 0).toBe(expectRecheck);
    }
  });

  test('여러 의심약 중 다른 약만 중단된 경우, 유지 중인 약의 쌍은 S3 재확인 대상으로 남는다', () => {
    const longRows = normalizeStepAExtraction({
      adrRows: [{ term: '두드러기', startDate: '2026-03-14', outcome: '알 수 없음', sae: '비중대' }],
      suspectRows: [
        { drug: '가상약 올리브', startDate: '2026-03-11', action: '용량변경없음' },
        { drug: '가상약 로즈', startDate: '2026-03-11', action: '중단' },
      ],
      concomRows: [],
    });
    const targets = gradeRecheckTargets({
      pairs: [
        {
          term: '두드러기',
          drug: '가상약 올리브',
          who: 'Probable',
          korItems: checklist(KOR_CHECKLIST_LABELS, { 1: 3, 2: 3, 4: 2, 5: 1 }),
          naranjoItems: checklist(NARANJO_CHECKLIST_LABELS, { 2: 2, 3: 1 }),
        },
        {
          term: '두드러기',
          drug: '가상약 로즈',
          who: 'Probable',
          korItems: checklist(KOR_CHECKLIST_LABELS, { 1: 3, 2: 3, 4: 2, 5: 1 }),
          naranjoItems: checklist(NARANJO_CHECKLIST_LABELS, { 2: 2, 3: 1 }),
        },
      ],
      who: 'Probable',
      opinion: '',
      rows: {
        adrRows: longRows.adrRows,
        suspectRows: longRows.suspectRows,
        concomRows: longRows.concomRows,
      },
      evaluator: createBlankCase(),
    });
    expect(targets.map((t) => t.pair.drug)).toEqual(['가상약 올리브']);
  });
});
