import { describe, expect, test } from 'vitest';
import { createBlankCase, DEFAULT_REPORT_CONFIG } from '../data/seedCases';
import { KOR_CHECKLIST_LABELS, NARANJO_CHECKLIST_LABELS } from '../domain/causalityScoring';
import { indexEmrLocal } from '../domain/emrIndex';
import { runLongEmrPipeline } from '../workspace/ai/longEmrPipeline';
import { buildParsedReview } from '../workspace/ai/reviewReplySpans';

const fillerVisit = (i: number) =>
  `2025-01-01 외래 ${i}번째 정기 방문.\nS) 특이 불편 없음. 식사 수면 양호.\nO) BP 120/76 HR 72.\nP) 기존 약 유지.`;

const checklist = (labels: readonly string[], scores: Record<number, number>) =>
  labels.map((label, idx) => ({
    label,
    state: (scores[idx + 1] ?? 0) > 0 ? ('ok' as const) : ('na' as const),
    score: scores[idx + 1] ?? 0,
    note: '합성',
  }));

describe('장문 EMR 분해 경로 경계·의견 불일치 전달·실패 복구 (모의 응답)', () => {
  test('8,000자 초과 장문에서 등급 하향 후 이유 문장이 거절되면 parsed.warnings로 사용자 안내가 전달된다', async () => {
    const core = '2026-06-01 합성약 PP 10mg 실제 투여 후 2026-06-03 발진 발생. 중단 후 경과 미상.';
    const raw = `${Array.from({ length: 140 }, (_, i) => fillerVisit(i)).join('\n\n')}\n\n${core}\n\n${Array.from({ length: 60 }, (_, i) => fillerVisit(i + 200)).join('\n\n')}`;
    expect(raw.length).toBeGreaterThan(8000);
    const doc = indexEmrLocal(raw, 'long_boundary_1');
    expect(doc.spans.length).toBeGreaterThan(1);
    const stages: string[] = [];

    const out = await runLongEmrPipeline({
      caseId: 'long_boundary_1',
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
            adrRows: [{ term: '발진', startDate: '2026-06-03', endDate: '', outcome: '알 수 없음', sae: '', action: '' }],
            suspectRows: [{ drug: '합성약 PP', startDate: '2026-06-01', endDate: '', action: '투여중지', rechallenge: '' }],
            concomRows: [],
          });
        }
        if (meta.stage === 'opinion') {
          return JSON.stringify({
            pairs: [{
              term: '발진',
              drug: '합성약 PP',
              who: 'Probable (상당히 확실함)',
              korItems: checklist(KOR_CHECKLIST_LABELS, { 1: 3, 2: 0 }),
              naranjoItems: checklist(NARANJO_CHECKLIST_LABELS, { 2: 2, 3: 0 }),
            }],
            who: 'Probable (상당히 확실함)',
            opinion: '대체원인 가능성이 낮다. 합성약 PP 발진은 WHO-UMC Probable로 판단한다.',
          });
        }
        if (meta.stage === 'recheck') {
          return JSON.stringify({ check: '중단 후 경과 미상', who: 'Possible' });
        }
        if (meta.stage === 'opinionFix') {
          return JSON.stringify({
            sentences: [
              { before: '대체원인 가능성이 낮다.', after: '대체원인 가능성을 배제할 수 없다.' },
              { before: '합성약 PP 발진은 WHO-UMC Probable로 판단한다.', after: '합성약 PP 발진은 WHO-UMC Possible로 판단한다.' },
            ],
          });
        }
        return '{}';
      },
    });

    expect(out.mode).toBe('decomposed');
    expect(stages).toContain('recheck');
    expect(stages).toContain('opinionFix');
    expect(out.aiWho).toBe('Possible');
    expect(out.opinion).toContain('대체원인 가능성이 낮다.');
    expect(out.opinion).toContain('WHO-UMC Possible');
    expect((out.opinionWarnings ?? []).length).toBeGreaterThan(0);

    const parsed = buildParsedReview(out);
    expect(parsed?.warnings.some((w) => w.includes('합성약 PP — 발진'))).toBe(true);
  });

  test('의견 생성(opinion) 실패 시 표는 보존하고 opinionMissing으로 안전하게 복구한다', async () => {
    const raw = Array.from({ length: 160 }, (_, i) => fillerVisit(i)).join('\n\n')
      + '\n\n2026-06-01 합성약 QQ 5mg 투여 후 2026-06-03 오심 발생.';
    const doc = indexEmrLocal(raw, 'long_boundary_2');
    expect(doc.spans.length).toBeGreaterThan(1);
    const out = await runLongEmrPipeline({
      caseId: 'long_boundary_2',
      rawEmr: raw,
      spans: doc.spans,
      annotations: doc.annotations,
      reportConfig: DEFAULT_REPORT_CONFIG,
      policy: 'clinical',
      enableChunkMap: false,
      evaluator: createBlankCase(),
      callAi: async (_prompt, meta) => {
        if (meta.stage === 'extract') {
          return JSON.stringify({
            adrRows: [{ term: '오심', startDate: '2026-06-03', endDate: '', outcome: '알 수 없음', sae: '', action: '' }],
            suspectRows: [{ drug: '합성약 QQ', startDate: '2026-06-01', endDate: '', action: '', rechallenge: '' }],
            concomRows: [],
          });
        }
        throw new Error('simulated timeout');
      },
    });
    expect(out.mode).toBe('decomposed');
    expect(out.opinionMissing).toBe(true);
    expect(out.rows.adrRows.length).toBe(1);
    expect(out.rows.suspectRows.length).toBe(1);
  });
});
