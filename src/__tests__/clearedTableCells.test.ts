import { act } from '@testing-library/react';
import { describe, expect, test } from 'vitest';
import { runReview } from '../../evals/seriousness/harness';
import { createBlankCase, DEFAULT_REPORT_CONFIG } from '../data/seedCases';
import { parseAdrUpdateResponse } from '../domain/adrUpdate';
import type { AdrCase, AdrRow, ConcomRow, StructuredProposal, SuspectRow } from '../types/adr';
import { buildReportSystemPrompt } from '../utils/chatPrompt';
import { buildStepAPrompt } from '../utils/promptStages';
import { applyProposalTarget } from '../workspace/chatProposals';
import { buildAiProofreading } from '../workspace/proofreading';
import { previewStructuredProposal } from '../workspace/proposalApplyPreview';
import { applyStructuredProposalGuarded, applyStructuredProposalWithOverride } from '../workspace/proposalNumericGuard';
import { applyParsedReview } from '../workspace/reviewResult';
import { setup } from './support/useAiWorkflowHarness';

/** 평가자가 지우거나 모름으로 바꾸라고 한 칸은 비우고, AI가 말없이 비운 칸은 남긴다. */
const SUSPECT: SuspectRow = { drug: '합성약 A', kpicQuery: '합성약', dose: '2', doseNote: '25mg', freq: '3', interval: '2', startDate: '2026-12-01', endDate: '2026-12-05', indication: '폐렴', meddraCode: '10035664', action: '투여중지', rechallenge: '재투여하지 않음', lot: 'L123' };
const CONCOM: ConcomRow = { drug: '합성약 B', kpicQuery: '합성약', dose: '1', doseNote: '5mg', freq: '2', interval: '3', startDate: '2026-11-01', endDate: '2026-12-03', indication: '고혈압', meddraCode: '10020772', action: '용량변경없음', note: '감별 대상' };
const ADR: AdrRow = { term: '발진', meddra: '10037844', startDate: '2026-12-03', endDate: '2026-12-06', timeNote: '투여 2일 후', outcome: '회복됨', sae: '비중대', action: '항히스타민제 투여' };
const TABLES = { suspectRows: [SUSPECT], concomRows: [CONCOM], adrRows: [ADR] };
const SOURCE = '합성약 A와 합성약 B 투여 후 발진 발생.';
const LONG = `${Array.from({ length: 120 }, (_, index) => `2024-0${(index % 9) + 1}-10 경과기록 작성과: 가정의학과\nS) 특별한 불편 없음. 식사와 수면 양호함.\nP) 저염식과 운동 지속하도록 설명함. 다음 정기 방문 안내함.`).join('\n\n')}\n\n`;

const caseOf = (source = SOURCE): AdrCase => ({ ...createBlankCase(), id: `clear_${Math.random()}`, isBlank: false, dateSort: '2026-12-20', detail: source, rawEmr: source, ...TABLES });
const replyOf = (answer: object) => `\`\`\`adr-update\n${JSON.stringify({ opinion: '합성약 A 투여 후 발진이 발생하였다.', ...answer })}\n\`\`\``;
const parse = (answer: object) => {
  const parsed = parseAdrUpdateResponse(replyOf(answer));
  if (!parsed.ok) throw new Error('답변을 읽지 못했습니다.');
  return parsed;
};
const cell = (table: string, row: string, field: string) => ({ table, row, field });

/** 평가자가 '합성약 A의 종료일과 투여 조치를 지워 줘'라고 했을 때의 답변. 횟수와 간격은 AI가 말없이 비웠다. */
const CLEARED_ANSWER = {
  suspectRows: [{ ...SUSPECT, endDate: '', action: '알 수 없음', freq: '', interval: '알 수 없음' }],
  adrRows: [{ ...ADR, outcome: '알 수 없음', endDate: '' }],
  clearedCells: [cell('suspectRows', '합성약 A', 'endDate'), cell('suspectRows', '합성약 A', 'action'), cell('adrRows', '발진', 'outcome')],
};
const CLEARED_SUSPECT = { ...SUSPECT, endDate: '', action: '알 수 없음' };
const CLEARED_ADR = { ...ADR, outcome: '알 수 없음' };

describe('평가자가 정한 제안은 내용 그대로 적용한다', () => {
  const proposalOf = (kind: 'suspect' | 'adr', payload: object) => ({ id: 'p1', kind, label: '표', summary: '', payload, applied: false }) as StructuredProposal;

  test.each([
    ['종료일을 비움', 'suspect', { suspectRows: [{ ...SUSPECT, endDate: '' }] }],
    ['투여 조치를 알 수 없음으로 바꿈', 'suspect', { suspectRows: [{ ...SUSPECT, action: '알 수 없음' }] }],
    ['회복 결과를 알 수 없음으로 바꿈', 'adr', { adrRows: [{ ...ADR, outcome: '알 수 없음' }] }],
  ] as const)('%s', (_label, kind, payload) => {
    const proposal = proposalOf(kind, payload);
    const next = applyStructuredProposalGuarded({ ...caseOf(), pendingProposals: [proposal] }, proposal);
    expect(next).toMatchObject(payload);
  });

  test('AI의 제안을 평가자가 고쳐 적용하면 고친 빈칸을 지킨다', () => {
    const working = caseOf();
    const pendingProposals = buildAiProofreading(working.detail, working, [], parse({ suspectRows: [SUSPECT] })).proposals;
    const id = pendingProposals.find((item) => item.kind === 'suspect')!.id;
    const suspectRows = [{ ...SUSPECT, endDate: '', action: '알 수 없음' }];
    const prev = { ...working, pendingProposals };
    expect(applyStructuredProposalWithOverride(prev, id, { suspectRows }).suspectRows).toEqual(suspectRows);
    expect(previewStructuredProposal(prev, id, { suspectRows })).toMatchObject({ applied: true, blocked: false });
  });
});

test('첨삭: 지우라고 한 칸을 카드에 보여 주고, 적용하면 그 칸만 비운다', () => {
  const working = caseOf();
  const pendingProposals = buildAiProofreading(working.detail, working, [], parse(CLEARED_ANSWER)).proposals;
  const suspect = pendingProposals.find((item) => item.kind === 'suspect')!;
  const adr = pendingProposals.find((item) => item.kind === 'adr')!;
  expect(suspect.summary).toContain('비움: 합성약 A 종료일, 합성약 A 투여 조치');
  expect(adr.summary).toContain('비움: 발진 회복 결과');
  const first = applyProposalTarget({ ...working, pendingProposals }, { kind: 'structured', id: suspect.id });
  if (!first.ok) throw new Error(first.message);
  const second = applyProposalTarget(first.next, { kind: 'structured', id: adr.id });
  if (!second.ok) throw new Error(second.message);
  expect(second.next).toMatchObject({ suspectRows: [CLEARED_SUSPECT], adrRows: [CLEARED_ADR] });
});

describe.each([['짧은 원문', ''], ['긴 원문', LONG]])('리뷰(%s)', (_label, prefix) => {
  const review = async (answer: object) => {
    const result = await runReview(caseOf(prefix + SOURCE), async () => replyOf(answer), '합성약 A와 발진 표에서 말한 칸을 비워 줘');
    if (!result) throw new Error('답변을 읽지 못했습니다.');
    return result.final;
  };

  test('지우라고 한 칸만 비우고, 말없이 비운 칸은 남긴다', async () => {
    const final = await review({ ...CLEARED_ANSWER, concomRows: [{ drug: '합성약 B' }] });
    expect(final.suspectRows).toMatchObject([CLEARED_SUSPECT]);
    expect(final.adrRows).toMatchObject([CLEARED_ADR]);
    expect(final.concomRows).toMatchObject([CONCOM]);
    expect(final).not.toHaveProperty('clearedCells');
    expect(final.suspectRows[0]).not.toHaveProperty('clearedCells');
  });

  test('용량이나 투여 목적을 지우면 딸린 값도 함께 지운다', async () => {
    const final = await review({ ...TABLES, suspectRows: [{ drug: '합성약 A' }], clearedCells: [cell('suspectRows', '합성약 A', 'dose'), cell('suspectRows', '합성약 A', 'indication')] });
    expect(final.suspectRows).toMatchObject([{ ...SUSPECT, dose: '', doseNote: '', indication: '', meddraCode: '' }]);
  });

  test('선택지 밖의 문장을 적은 칸은 비운 칸이 아니므로 평가자의 값을 남긴다', async () => {
    const final = await review({
      ...TABLES,
      suspectRows: [{ ...SUSPECT, drug: '합성약 A 25mg', action: '중단하지 않음', rechallenge: '재발 여부 불명' }],
      concomRows: [{ ...CONCOM, action: '중단 여부 불명' }],
      adrRows: [{ ...ADR, outcome: '환자가 사망함', sae: '비중대 아님' }],
      clearedCells: [
        cell('suspectRows', '합성약 A', 'action'), cell('suspectRows', '합성약 A 25mg', 'rechallenge'), cell('concomRows', '합성약 B', 'action'),
        cell('adrRows', '발진', 'outcome'), cell('adrRows', '발진', 'sae'),
      ],
    });
    expect(final.suspectRows).toMatchObject([{ action: SUSPECT.action, rechallenge: SUSPECT.rechallenge }]);
    expect(final.concomRows).toMatchObject([{ action: CONCOM.action }]);
    expect(final.adrRows).toMatchObject([{ outcome: ADR.outcome, sae: ADR.sae }]);
  });

  test('모른다는 다른 표현으로 적어도 지우라고 한 칸은 비운다', async () => {
    const final = await review({ ...TABLES, adrRows: [{ ...ADR, outcome: '기록 없음' }], clearedCells: [cell('adrRows', '발진', 'outcome')] });
    expect(final.adrRows).toMatchObject([CLEARED_ADR]);
  });

  test('목록이 잘못됐거나 다른 행을 가리키면 값을 남긴다', async () => {
    for (const clearedCells of ['endDate', [null, 'endDate', {}, cell('meta', '합성약 A', 'endDate')], [cell('suspectRows', '합성약 C', 'endDate')], [cell('concomRows', '합성약 A', 'endDate')]]) {
      const final = await review({ ...TABLES, suspectRows: [{ ...SUSPECT, endDate: '' }], clearedCells });
      expect(final.suspectRows).toMatchObject([SUSPECT]);
    }
  });
});

describe.each([['짧은 원문', ''], ['긴 원문', LONG]])('사용자가 글을 쓰지 않은 실행(%s)', (_label, prefix) => {
  const working = caseOf(prefix + SOURCE);
  const start = () => {
    const live = { ok: true as const, data: { reply: replyOf(CLEARED_ANSWER), providerUsed: 'synthetic', modelUsed: 'fixed', phiMasked: false } };
    const { result, updateCaseById } = setup({
      curCase: working, getCaseById: () => working,
      callAiWithAdrJsonRetry: async () => ({ live, parsed: parse(CLEARED_ANSWER) }),
      prepareChatSession: async () => ({ send: async () => live }),
    });
    const saved = () => updateCaseById.mock.calls.reduce((current, [, update]) => update(current), working);
    return { workflow: () => result.current, saved };
  };

  test('리뷰 단추: AI가 목록을 잘못 적어도 값을 남기고 비웠다고 알리지 않는다', async () => {
    const { workflow, saved } = start();
    const run = await act(() => workflow().runReview());
    expect(run.ok).toBe(true);
    expect(saved()).toMatchObject(TABLES);
    expect(JSON.stringify(run)).not.toContain('요청에 따라');
  });

  test('채팅으로 지워 달라고 한 리뷰: 말한 칸을 비우고 알린다', async () => {
    const { workflow, saved } = start();
    const run = await act(() => workflow().runReview({ userPrompt: '합성약 A 종료일과 투여 조치, 발진 회복 결과를 지워줘' }));
    expect(saved()).toMatchObject({ suspectRows: [CLEARED_SUSPECT], adrRows: [CLEARED_ADR] });
    expect(JSON.stringify(run)).toContain('요청에 따라 표에서 비웠습니다');
  });

  test('교정 단추와 채팅 첨삭도 같다', async () => {
    const summaryAfter = async (request?: string) => {
      const { workflow, saved } = start();
      await act(() => workflow().runEditProofread(request));
      return saved().pendingProposals?.find((item) => item.kind === 'suspect');
    };
    const button = await summaryAfter();
    expect(button?.summary).not.toContain('비움');
    expect(button?.payload.clearedCells).toEqual([]);
    expect((await summaryAfter('합성약 A 종료일과 투여 조치를 지워줘'))?.summary).toContain('비움: 합성약 A 종료일');
  });
});

test('리뷰가 바로 비운 칸은 안내에 남긴다', () => {
  const working = caseOf();
  const apply = (answer: object) => applyParsedReview({ working, parsed: parse(answer), sourceDetail: working.detail, sourceRawEmr: working.rawEmr, reportProgress: () => undefined }).guardrailWarnings.join();
  expect(apply(CLEARED_ANSWER)).toContain('요청에 따라 표에서 비웠습니다: 발진 회복 결과, 합성약 A 종료일, 합성약 A 투여 조치');
  expect(apply({ ...CLEARED_ANSWER, clearedCells: undefined })).not.toContain('비웠습니다');
});

test('첨삭·리뷰·긴 원문 추출 프롬프트가 지우라고 한 칸을 따로 적게 한다', () => {
  const promptOf = (scope: 'edit' | 'review' | 'write') => buildReportSystemPrompt({ history: '', scope, reportConfig: DEFAULT_REPORT_CONFIG, userRefs: [], pathBCases: [], curCase: caseOf() });
  for (const prompt of [promptOf('edit'), promptOf('review'), buildStepAPrompt({ spans: [], annotations: [] })]) expect(prompt).toContain('clearedCells');
  expect(promptOf('write')).not.toContain('clearedCells');
});
