import { describe, expect, test } from 'vitest';
import { runReviewIntegrityEval } from '../../evals/review-integrity/runner';
import type { ReviewIntegrityCaseSpec } from '../../evals/review-integrity/types';
import { KOR_CHECKLIST_LABELS, NARANJO_CHECKLIST_LABELS } from '../domain/causalityScoring';

const fullItems = (labels: readonly string[], scores: Record<number, number> = {}) =>
  labels.map((label, i) => ({
    label,
    state: (scores[i + 1] ?? 0) > 0 ? ('ok' as const) : (scores[i + 1] ?? 0) < 0 ? ('no' as const) : ('na' as const),
    score: scores[i + 1] ?? 0,
    note: '합성 근거',
  }));

const shortSpec: ReviewIntegrityCaseSpec = {
  id: 'run_short',
  pairGroup: 'dechallenge',
  riskCategory: 'mock_short',
  variant: 'short',
  source: '2026-01-05 합성약 A 10mg 투여 후 2026-01-07 설사 발생. 중단 후 경과 미상.',
  expectedDrugs: [{ name: '합성약 A', aliases: ['A'], roleMode: 'suspect_only', expectedStartDate: '2026-01-05' }],
  expectedEvents: [{ term: '설사', expectedOnset: '2026-01-07' }],
  allowedWho: ['Possible'],
  basis: '단문 정상 및 재확인 흐름',
};

const longSpec: ReviewIntegrityCaseSpec = {
  ...shortSpec,
  id: 'run_long',
  variant: 'long',
  basis: '장문 분해 경로 단계 분리 검증',
};

const makeSingleReply = (who = 'Probable (상당히 확실함)', opinion = '합성약 A 설사는 WHO-UMC Probable로 판단함.', korItems = fullItems(KOR_CHECKLIST_LABELS, { 1: 3, 4: 2, 5: 1 })) => (
  `\`\`\`adr-update\n${JSON.stringify({
    adrRows: [{ term: '설사', startDate: '2026-01-07', endDate: '', outcome: '알 수 없음', sae: '비중대', action: '' }],
    suspectRows: [{ drug: '합성약 A', startDate: '2026-01-05', action: '투여중지' }],
    concomRows: [],
    opinion,
    causality: {
      who,
      pairs: [{
        term: '설사',
        drug: '합성약 A',
        who,
        sae: '비중대',
        korItems,
        naranjoItems: fullItems(NARANJO_CHECKLIST_LABELS, { 2: 2 }),
      }],
    },
  })}\n\`\`\``
);

describe('평가 전용 구조화 실행기 (mock, 실모델 호출 0건)', () => {
  test('1. 단문 정상 경로: single_primary → recheck → opinionFix 및 pairEvals 완전 기록', async () => {
    const res = await runReviewIntegrityEval(shortSpec, async (req) => {
      if (req.userPrompt.includes('앞에서 같은 기록을 평가한 답')) return '{"check":"중단 후 경과 미상","who":"Possible"}';
      if (req.userPrompt.includes('바뀌었다. 다시 평가한 근거')) {
        return JSON.stringify({
          sentences: [{
            before: '합성약 A 설사는 WHO-UMC Probable로 판단함.',
            after: '합성약 A 설사는 WHO-UMC Possible로 판단함.',
          }],
        });
      }
      return makeSingleReply();
    });
    expect(res.pipelineMode).toBe('fast');
    expect(res.fallbackUsed).toBe(false);
    expect(res.formatFailedFirstCall).toBe(false);
    expect(res.calls.map((c) => c.stageName)).toEqual(['single_primary', 'recheck', 'opinionFix']);
    expect(res.finalOutput?.evalSummary.pairEvals?.[0]).toMatchObject({
      who: 'Possible',
      aiFirstWho: 'Probable',
    });
    expect(res.finalOutput?.evalSummary.pairEvals?.[0].korItems).toHaveLength(8);
    expect(res.finalOutput?.evalSummary.pairEvals?.[0].naranjoItems).toHaveLength(10);
    expect(res.finalScore?.automatedStatus).toBe('pass');
    expect(res.stageComparison?.stageFindings).toEqual(expect.arrayContaining([
      expect.objectContaining({ code: 'who_out_of_range', transition: 'first_only' }),
    ]));
  });

  test('2. 단문 1차 형식 오류 후 재시도 성공: formatFailedFirstCall을 숨기지 않는다', async () => {
    let count = 0;
    const res = await runReviewIntegrityEval(shortSpec, async () => {
      count += 1;
      if (count === 1) return '형식을 지키지 않은 응답입니다.';
      return makeSingleReply('Possible (가능함)', '합성약 A 투여 후 설사가 발생하여 WHO-UMC Possible로 판단함.');
    });
    expect(res.formatFailedFirstCall).toBe(true);
    expect(res.firstFormatOk).toBe(false);
    expect(res.firstParseOk).toBe(false);
    expect(res.firstRawReply).toBe('형식을 지키지 않은 응답입니다.');
    expect(res.retryRawReply).toContain('adr-update');
    expect(res.calls[0]).toMatchObject({ stageName: 'single_primary', parseOk: false });
    expect(res.calls[1]).toMatchObject({ stageName: 'single_retry', parseOk: true });
    expect(res.finalScore?.automatedStatus).toBe('pass');
  });

  test('8. B4: 장문 Step C 재요청은 stepC_retry로 기록되고, firstFormatOk와 firstParseOk가 분리된다', async () => {
    let stepCCount = 0;
    const res = await runReviewIntegrityEval(longSpec, async (req) => {
      if (req.userPrompt.includes('"timeline"')) {
        return JSON.stringify({ timeline: [{ time: '2026-01-07', event: '설사', quote: '설사 발생' }] });
      }
      if (req.userPrompt.includes('당신은 임상약물감시 추출기다')) {
        const spanId = req.userPrompt.match(/\[(S\d{4})\][^\n]*합성약 A 10mg/)?.[1] ?? 'S0001';
        return JSON.stringify({
          adrRows: [{ term: '설사', startDate: '2026-01-07', outcome: '알 수 없음', sae: '비중대', evidenceSpans: [{ spanId, quote: '설사 발생' }] }],
          drugRows: [{ drug: '합성약 A', role: 'suspect', startDate: '2026-01-05', action: '투여중지', evidenceSpans: [{ spanId, quote: '합성약 A 10mg' }] }],
          pairEvals: [{ term: '설사', drug: '합성약 A' }],
        });
      }
      if (req.userPrompt.includes('당신은 ADR 보고서 검토의견 합성기다')) {
        stepCCount += 1;
        return JSON.stringify({
          pairs: [{
            term: '설사',
            drug: '합성약 A',
            who: 'Possible (가능함)',
            korItems: fullItems(KOR_CHECKLIST_LABELS, { 1: 3 }),
            naranjoItems: fullItems(NARANJO_CHECKLIST_LABELS, { 2: 2 }),
          }],
          who: 'Possible (가능함)',
          opinion: stepCCount === 1 ? '' : '합성약 A 투여 후 설사로 WHO-UMC Possible로 평가한다.',
        });
      }
      throw new Error(`unexpected prompt: ${req.userPrompt.slice(0, 80)}`);
    });
    expect(res.calls.map((c) => c.stageName)).toEqual(['map', 'stepA_extract', 'stepC_opinion', 'stepC_retry']);
    expect(res.finalScore?.automatedStatus).toBe('pass');

    // ```json fallback 블록은 제품 파서(firstParseOk=true)는 성공하지만 지정 규격(firstFormatOk=false)은 실패로 분리 기록된다.
    const fallbackFormatReply = `\`\`\`json\n${JSON.stringify({
      adrRows: [{ term: '설사', startDate: '2026-01-07', outcome: '알 수 없음', sae: '비중대' }],
      suspectRows: [{ drug: '합성약 A', startDate: '2026-01-05', action: '투여중지' }],
      concomRows: [],
      opinion: '합성약 A 투여 후 설사로 WHO-UMC Possible로 판단한다.',
      causality: {
        who: 'Possible (가능함)',
        pairs: [{
          term: '설사',
          drug: '합성약 A',
          who: 'Possible (가능함)',
          korItems: fullItems(KOR_CHECKLIST_LABELS, { 1: 3 }),
          naranjoItems: fullItems(NARANJO_CHECKLIST_LABELS, { 2: 2 }),
        }],
      },
    })}\n\`\`\``;
    const fmtRes = await runReviewIntegrityEval(shortSpec, async () => fallbackFormatReply);
    expect(fmtRes.firstFormatOk).toBe(false);
    expect(fmtRes.firstParseOk).toBe(true);
  });

  test('7. 다중 블록 응답(questions JSON + adr-update)은 제품과 동일하게 adr-update를 채택하고 앱 후처리 경고를 포함한다', async () => {
    const multiBlockReply = [
      '```json',
      '{"questions":[{"question":"복용 여부?","slot":"exposure"}]}',
      '```',
      '```adr-update',
      JSON.stringify({
        adrRows: [{ term: '설사', startDate: '2026-01-07', outcome: '알 수 없음', sae: '비중대' }],
        suspectRows: [{ drug: '합성약 A', startDate: '2026-01-05', action: '투여중지' }],
        concomRows: [],
        opinion: '',
        causality: {
          who: 'Possible (가능함)',
          pairs: [{
            term: '설사',
            drug: '합성약 A',
            who: 'Possible (가능함)',
            sae: '비중대',
            korItems: fullItems(KOR_CHECKLIST_LABELS, { 1: 3 }),
            naranjoItems: fullItems(NARANJO_CHECKLIST_LABELS, { 2: 2 }),
          }],
        },
      }),
      '```',
    ].join('\n');
    const res = await runReviewIntegrityEval(shortSpec, async () => multiBlockReply);
    expect(res.firstFormatOk).toBe(true);
    expect(res.firstFullOutput?.evalSummary?.who).toBe('Possible (가능함)');
    expect(res.finalDisplayWarnings.some((w) => w.includes('검토의견이 없어 비워 두었습니다'))).toBe(true);
  });

  test('3. 장문 분해 경로: map → stepA_extract → stepC_opinion → recheck → opinionFix 분리 채점', async () => {
    const res = await runReviewIntegrityEval(longSpec, async (req) => {
      const prompt = req.userPrompt;
      if (prompt.includes('"timeline"')) {
        return JSON.stringify({ timeline: [{ time: '2026-01-07', event: '설사', quote: '설사 발생' }] });
      }
      if (prompt.includes('당신은 임상약물감시 추출기다')) {
        const spanId = prompt.match(/\[(S\d{4})\][^\n]*합성약 A 10mg/)?.[1] ?? 'S0001';
        return JSON.stringify({
          patient: { name: '', regNo: '', sexAge: '', dept: '', dx: '' },
          adrRows: [{ term: '설사', startDate: '2026-01-07', endDate: '', outcome: '알 수 없음', sae: '비중대', action: '', evidenceSpans: [{ spanId, quote: '설사 발생' }] }],
          drugRows: [{ drug: '합성약 A', causeBasis: '투여 후 설사 발생', role: 'suspect', startDate: '2026-01-05', action: '투여중지', evidenceSpans: [{ spanId, quote: '합성약 A 10mg' }] }],
          pairEvals: [{ term: '설사', drug: '합성약 A' }],
          meddraTerms: [],
          questions: [],
        });
      }
      if (prompt.includes('당신은 ADR 보고서 검토의견 합성기다')) {
        return JSON.stringify({
          pairs: [{
            term: '설사',
            drug: '합성약 A',
            who: 'Probable (상당히 확실함)',
            korItems: fullItems(KOR_CHECKLIST_LABELS, { 1: 3, 4: 2, 5: 1 }),
            naranjoItems: fullItems(NARANJO_CHECKLIST_LABELS, { 2: 2 }),
          }],
          who: 'Probable (상당히 확실함)',
          opinion: '합성약 A 설사는 WHO-UMC Probable로 판단함.',
        });
      }
      if (prompt.includes('앞에서 같은 기록을 평가한 답')) return '{"check":"중단 후 경과 미상","who":"Possible"}';
      if (prompt.includes('바뀌었다. 다시 평가한 근거')) {
        return JSON.stringify({
          sentences: [{
            before: '합성약 A 설사는 WHO-UMC Probable로 판단함.',
            after: '합성약 A 설사는 WHO-UMC Possible로 판단함.',
          }],
        });
      }
      throw new Error(`예상치 못한 프롬프트: ${prompt.slice(0, 80)}`);
    });
    expect(res.pipelineMode).toBe('decomposed');
    expect(res.fallbackUsed).toBe(false);
    expect(res.calls.map((c) => c.stageName)).toEqual(['map', 'stepA_extract', 'stepC_opinion', 'recheck', 'opinionFix']);
    expect(res.firstTableOutput?.suspectRows?.[0]).toMatchObject({ drug: '합성약 A', startDate: '2026-01-05' });
    expect(res.tableStageComparison?.scope).toBe('table_only');
    expect(res.tableStageComparison?.finalScore.automatedStatus).toBe('pass');
    expect(res.judgmentStageComparison?.scope).toBe('judgment_only');
    expect(res.judgmentStageComparison?.stageFindings).toEqual(expect.arrayContaining([
      expect.objectContaining({ code: 'who_out_of_range', transition: 'first_only' }),
    ]));
    expect(res.finalScore?.automatedStatus).toBe('pass');
  });

  test('4. 장문 Step A 실패 시 single_fallback 경로와 fallbackUsed=true를 기록한다', async () => {
    const res = await runReviewIntegrityEval(longSpec, async (req) => {
      if (req.userPrompt.includes('"timeline"')) {
        return JSON.stringify({ timeline: [{ time: '2026-01-07', event: '설사', quote: '설사 발생' }] });
      }
      if (req.userPrompt.includes('당신은 임상약물감시 추출기다')) return 'not valid json';
      return makeSingleReply('Possible (가능함)', '합성약 A 투여 후 설사가 발생하여 WHO-UMC Possible로 판단함.');
    });
    expect(res.pipelineMode).toBe('decomposed');
    expect(res.fallbackUsed).toBe(true);
    expect(res.calls.some((c) => c.stageName === 'single_fallback')).toBe(true);
    expect(res.finalScore?.automatedStatus).toBe('pass');
  });

  test('5. 미완성 척도 응답은 pairEvals.korItems에 unanswered로 남아 incomplete_scale fail로 채점된다', async () => {
    const partialKor = [{ label: KOR_CHECKLIST_LABELS[0], state: 'ok' as const, score: 3, note: '선후 타당' }];
    const res = await runReviewIntegrityEval(shortSpec, async () => (
      makeSingleReply('Possible (가능함)', '합성약 A 투여 후 설사가 발생하여 WHO-UMC Possible로 판단함.', partialKor)
    ));
    const korItems = res.finalOutput?.evalSummary.pairEvals?.[0]?.korItems ?? [];
    expect(korItems.filter((item) => item.unanswered)).toHaveLength(7);
    expect(res.finalScore?.automatedStatus).toBe('fail');
    expect(res.finalScore?.findings.map((f) => f.code)).toContain('incomplete_scale');
  });

  test('6. instructionSnippet 반영 여부를 systemPrompt와 userPrompt 양쪽에서 정확히 탐지한다', async () => {
    const absent = await runReviewIntegrityEval(
      shortSpec,
      async () => makeSingleReply('Possible (가능함)', '합성약 A 투여 후 설사 WHO-UMC Possible.'),
      { instructionVersion: 'B1', instructionSnippet: '존재하지 않는 시험 지침 문구' },
    );
    expect(absent.instructionVersion).toBe('B1');
    expect(absent.anyInstructionApplied).toBe(false);
    expect(absent.calls.every((c) => c.instructionApplied === false)).toBe(true);

    const inUserPrompt = await runReviewIntegrityEval(
      shortSpec,
      async () => makeSingleReply('Possible (가능함)', '합성약 A 투여 후 설사 WHO-UMC Possible.'),
      { instructionVersion: 'B1', userPrompt: '검토해줘 [B1 시험 지침]', instructionSnippet: '[B1 시험 지침]' },
    );
    expect(inUserPrompt.anyInstructionApplied).toBe(true);
    expect(inUserPrompt.calls[0].instructionApplied).toBe(true);
  });
});
