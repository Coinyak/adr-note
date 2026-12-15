import { describe, expect, test, vi } from 'vitest';
import { createBlankCase } from '../data/seedCases';
import { DEFAULT_WRITING_SETTINGS } from '../utils/a4Writing';
import { buildAiProofreading, buildLocalProofreading } from '../workspace/proofreading';
import { reviewOpenQuestions } from '../workspace/reviewSnapshot';
import { captureReviewSnapshot, appliedClarificationAnswerIds, reconcileCaseClarifications } from '../workspace/reviewSnapshot';
import { mergeClarificationQuestions, normalizeClarificationQuestions, setClarificationAnswer } from '../workspace/clarification';
import { planChatHistory } from '../workspace/chatHistory';
import { prepareChatReport } from '../workspace/chatReport';
import { applyReviewResponse, prepareReviewedCase } from '../workspace/reviewResult';
import { applyAllStructuredProposals, applyStructuredProposal } from '../domain/adrUpdate';
import type { StructuredProposal } from '../types/adr';
import { generateWritingDraft, type WritingDraftRequest } from '../workspace/writingDraft';

describe('workflow boundaries', () => {
  test('writing request returns preview without mutating the source', async () => {
    const source = createBlankCase();
    source.detail = '합성 본문';
    const call = vi.fn(async (_request: WritingDraftRequest) => ({ live: { ok: true as const, data: { reply: '', providerUsed: 'test', modelUsed: '', phiMasked: false } }, parsed: { ok: true as const, data: { detail: '새 초안' }, cleanReply: '', warnings: [] } }));
    const result = await generateWritingDraft(source.detail, '추가 메모', DEFAULT_WRITING_SETTINGS, source, new AbortController().signal, call);
    expect(result).toEqual({ ok: true, text: '새 초안' });
    expect(source.detail).toBe('합성 본문');
    expect(call.mock.calls[0][0].userPrompt).toContain('추가 메모');
  });

  test('proofreading keeps the original while creating confirm-only detail and table proposals', () => {
    const source = createBlankCase();
    source.detail = '합성 원문';
    const result = buildAiProofreading(source.detail, source, [], { ok: true, data: { revisedDetail: '정리된 본문', title: '새 제목' }, cleanReply: '', warnings: [] });
    expect(result.proposals.some((item) => item.kind === 'detail')).toBe(true);
    expect(source.detail).toBe('합성 원문');
    expect(buildLocalProofreading(source.detail, source, []).fixes.every((fix) => fix.type === 'spell')).toBe(true);
  });

  test('review snapshot detects later edits, proposals and evidence', () => {
    const source = createBlankCase();
    const changed = captureReviewSnapshot(source);
    expect(changed(source)).toBe(false);
    expect(changed({ ...source, editQuestionItems: [{ id: 'q', question: '확인?', options: [], status: 'answered', selectedOption: '예' }] })).toBe(true);
    expect(changed({ ...source, title: '사용자가 변경' })).toBe(true);
    expect(changed({ ...source, rawEmr: '새 원문' })).toBe(true);
    expect(changed({ ...source, evidence: [{ id: 'new' }] as unknown as typeof source.evidence })).toBe(true);
  });

  test('review prepares the updated opinion and leaves structural proposals awaiting confirmation', () => {
    const source = { ...createBlankCase(), detail: '첨삭 본문', originalDetail: '쓰기 원문' };
    const response = applyReviewResponse(source, {
      ok: true,
      data: {
        opinion: '합성 검토의견',
        detail: '모델 본문',
        reportSplit: { reason: '분리 사유', events: [{ term: '발진' }, { term: '오심' }] },
      },
      cleanReply: '',
      warnings: [],
    });
    expect(response.confirmProposals.map(proposal => proposal.kind)).toContain('split');
    const reviewedAt = '2026-12-03T00:00:00Z';
    const final = prepareReviewedCase(response.working, response.confirmProposals, reviewedAt);
    expect(final).toMatchObject({ detail: '첨삭 본문', originalDetail: '쓰기 원문', opinion: '합성 검토의견', lastStep: 3 });
    expect(final.pendingProposals?.find(proposal => proposal.kind === 'split')?.applied).toBe(false);
    expect(prepareReviewedCase(final, response.confirmProposals, reviewedAt).pendingProposals).toEqual(final.pendingProposals);
  });

  test('review clears unrecorded drug actions and warns about unsupported recovery claims', () => {
    const source = { ...createBlankCase(), detail: '합성약 A 복용 후 발진 발생. 이후 경과 기록 없음.' };
    const response = applyReviewResponse(source, {
      ok: true,
      data: {
        opinion: '합성약 A 중단 후 호전되어 Probable로 평가합니다.',
        suspectRows: [{
          drug: '합성약 A',
          kpicQuery: '',
          dose: '',
          doseNote: '',
          freq: '',
          interval: '',
          startDate: '',
          endDate: '',
          indication: '',
          meddraCode: '',
          action: '투여중지',
          rechallenge: '',
          lot: '',
        }],
      },
      cleanReply: '',
      warnings: [],
    });
    expect(response.working.suspectRows[0]?.action).toBe('');
    expect(response.guardrailWarnings.some((warning) => warning.includes('근거를 확인하지 못해'))).toBe(true);
    expect(response.guardrailWarnings.some((warning) => warning.includes('호전/회복'))).toBe(true);
  });

  test('writing chat response edits the draft without applying clinical report fields', () => {
    const source = { ...createBlankCase(), detail: '기존 본문', opinion: '기존 검토의견' };
    const result = prepareChatReport(source, {
      ok: true, data: { title: '새 제목', detail: '새 본문', opinion: '모델 검토의견' }, cleanReply: '', warnings: [],
    });
    expect(result.working).toMatchObject({ title: '새 제목', detail: '새 본문', opinion: '기존 검토의견' });
    expect(result.appliedFields).toEqual(['제목', '상세내용']);
  });

  test('chat history forks before edited message and isolates different reports', () => {
    const messages = [
      { id: 'u1', sender: 'user' as const, text: '질문', meta: '' },
      { id: 'a1', sender: 'ai' as const, text: '답', meta: '' },
      { id: 'u2', sender: 'user' as const, text: '수정 대상', meta: '' },
      { id: 'a2', sender: 'ai' as const, text: '이전 답', meta: '' },
    ];
    const thread = { id: 't1', caseId: 'c1', title: '', updatedAt: '', messages };
    expect(planChatHistory(thread, 'c1', 'u2')).toEqual({ kind: 'edited', parentThreadId: 't1', messages: messages.slice(0, 2) });
    expect(planChatHistory(thread, 'c2')).toEqual({ kind: 'new', messages: [] });
    expect(planChatHistory(thread, 'c2', 'u2')).toEqual({ kind: 'invalid-edit' });
  });
});

test('all document mutation paths reopen affected answers without disturbing unrelated changes', () => {
 const source = createBlankCase();
 source.detail = '약 A 투여 후 발진.'; source.rawEmr = source.detail;
 source.suspectRows = [{ drug: '약 A', action: '미상' }, { drug: '약 B', action: '미상' }] as typeof source.suspectRows;
 source.adrRows = [{ term: '발진' }] as typeof source.adrRows;
 source.editQuestionItems = [{ id: 'q', question: '중단?', options: [], slot: 'withdrawal', targetDrug: '약 A', targetAdr: '발진', evidenceQuote: source.detail, status: 'answered', resolved: true }];
 expect(reconcileCaseClarifications(source, { ...source, title: '제목' }).editQuestionItems?.[0].status).toBe('answered');
 expect(reconcileCaseClarifications(source, { ...source, rawEmr: source.rawEmr + ' 약 A 중단함.' }).editQuestionItems?.[0].status).toBe('reopened');
 const unrelated = { ...source, suspectRows: [source.suspectRows[0], { ...source.suspectRows[1], action: '투여중지' }] };
 expect(reconcileCaseClarifications(source, unrelated).editQuestionItems?.[0].status).toBe('answered');
 const related = { ...source, suspectRows: [{ ...source.suspectRows[0], action: '투여중지' }, source.suspectRows[1]] };
 expect(reconcileCaseClarifications(source, related).editQuestionItems?.[0].status).toBe('reopened');
 const id = normalizeClarificationQuestions(source.editQuestionItems)[0].id;
 expect(reconcileCaseClarifications(source, related, id).editQuestionItems?.[0].status).toBe('answered');
 source.editQuestionItems.push({ ...source.editQuestionItems[0], id: 'other', question: '중단 시점?', purpose: '시점' });
 const withOther = reconcileCaseClarifications(source, related, id).editQuestionItems!;
 expect(withOther.map(q => q.status)).toEqual(['answered', 'reopened']);
});

test('answers consumed by a review stay answered when the review rewrites their rows', () => {
 const source = createBlankCase();
 source.detail = '약 A 투여 후 발진.'; source.rawEmr = source.detail;
 source.suspectRows = [{ drug: '약 A', action: '미상' }, { drug: '약 B', action: '미상' }] as typeof source.suspectRows;
 source.adrRows = [{ term: '발진' }] as typeof source.adrRows;
 source.editQuestionItems = [
  { id: 'q', question: '중단?', options: [], slot: 'withdrawal', targetDrug: '약 A', targetAdr: '발진', evidenceQuote: source.detail, status: 'answered', resolved: true },
  { id: 'other', question: '알레르기 병력?', options: [], slot: 'history', targetDrug: '약 A', targetAdr: '발진', evidenceQuote: source.detail, status: 'answered', resolved: true },
 ];
 const afterReview = { ...source, suspectRows: [{ ...source.suspectRows[0], action: '투여중지' }, source.suspectRows[1]] };
 const ids = normalizeClarificationQuestions(source.editQuestionItems).map(q => q.id);
 expect(reconcileCaseClarifications(source, afterReview).editQuestionItems?.map(q => q.status)).toEqual(['reopened', 'reopened']);
 expect(reconcileCaseClarifications(source, afterReview, ids[0]).editQuestionItems?.map(q => q.status)).toEqual(['answered', 'reopened']);
 expect(reconcileCaseClarifications(source, afterReview, ids).editQuestionItems?.map(q => q.status)).toEqual(['answered', 'answered']);
});

test('review-applied answers reopen when the final document value conflicts', () => {
  const base = createBlankCase();
  base.detail = '약 A 투여 후 발진.';
  base.suspectRows = [{ drug: '약 A', action: '투여중지', startDate: '2026-11-01', endDate: '' }] as typeof base.suspectRows;
  base.adrRows = [{ term: '발진', startDate: '2026-11-02', endDate: '', outcome: '회복됨', sae: '비중대', action: '' }] as typeof base.adrRows;
  base.editQuestionItems = [
    { id: 'date', question: '발진일?', options: [], slot: 'onset', targetAdr: '발진', targetRowKind: 'adr', targetRowKey: 'adr:0:발진', dateField: 'startDate', status: 'answered', resolved: true, selectedOption: '2026-11-02' },
    { id: 'sae', question: '중대성?', options: [], slot: 'sae', targetAdr: '발진', targetRowKind: 'adr', status: 'answered', resolved: true, selectedOption: '비중대' },
    { id: 'action', question: '중단했나요?', options: [{ label: '중단', value: '중단', structuredValue: { kind: 'drug_action' as const, value: 'stopped' as const } }], slot: 'drug_action', targetDrug: '약 A', targetAdr: '발진', status: 'answered', resolved: true, selectedOption: '중단', answerValue: { kind: 'drug_action' as const, value: 'stopped' as const } },
    { id: 'history', question: '알레르기 병력?', options: [], slot: 'history', status: 'answered', resolved: true, selectedOption: '없음' },
  ];
  base.editQuestionItems.push({
    id: 'onset_slot', question: '발현일이 언제인가요?', options: [], slot: 'onset',
    targetAdr: '발진', status: 'answered', resolved: true, selectedOption: '2026-11-02',
  });
  base.editQuestionItems.push({
    id: 'onset_unscoped', question: '발현일이 언제인가요?', options: [], slot: 'onset',
    status: 'answered', resolved: true, selectedOption: '2026-11-02',
  });
  const ids = normalizeClarificationQuestions(base.editQuestionItems).map(q => q.id);
  const conflict = {
    ...base,
    adrRows: [{ ...base.adrRows[0], startDate: '2026-11-03', sae: '중대 (사망)' }] as typeof base.adrRows,
    suspectRows: [{ ...base.suspectRows[0], action: '용량변경없음' }] as typeof base.suspectRows,
  };
  const conflicted = reconcileCaseClarifications(base, conflict, ids).editQuestionItems || [];
  const statusOf = (id: string) => conflicted.find(q => q.id === id)?.status;
  expect(statusOf(ids[0])).toBe('reopened');
  expect(statusOf(ids[1])).toBe('reopened');
  expect(statusOf(ids[2])).toBe('reopened');
  expect(statusOf(ids[3])).toBe('answered');
  // dateField 없이 onset 슬롯만 있는 질문도 대상 이상반응이 하나면 표의 시작일과 비교한다.
  expect(statusOf(ids[4])).toBe('reopened');
  // 대상이 특정되지 않아 비교할 수 없으면 기존 행 변경 감지로 다시 연다.
  expect(statusOf(ids[5])).toBe('reopened');
  const matching = {
    ...base,
    title: '합성 제목',
    adrRows: [{ ...base.adrRows[0] }] as typeof base.adrRows,
    suspectRows: [{ ...base.suspectRows[0] }] as typeof base.suspectRows,
  };
  const matched = reconcileCaseClarifications(base, matching, ids).editQuestionItems || [];
  expect(matched.map(q => q.status)).toEqual(['answered', 'answered', 'answered', 'answered', 'answered', 'answered']);
});

test('exposure questions compare the suspect start date instead of the ADR onset', () => {
  const source = createBlankCase();
  source.detail = '약 A 투여 후 발진.';
  source.suspectRows = [{ drug: '약 A', action: '미상', startDate: '2026-11-03', endDate: '' }] as typeof source.suspectRows;
  source.adrRows = [{ term: '발진', startDate: '2026-11-02', endDate: '', outcome: '회복됨', sae: '비중대', action: '' }] as typeof source.adrRows;
  source.editQuestionItems = [{ id: 'exposure', question: '약 A 투여 시작일?', options: [], slot: 'exposure', targetDrug: '약 A', targetAdr: '발진', status: 'answered', resolved: true, selectedOption: '2026-11-02' }];
  const ids = normalizeClarificationQuestions(source.editQuestionItems).map(q => q.id);
  // ADR 행은 그대로 두고 의심약 행만 바꿔, 약 시작일(11/3)과 답변(11/2)의 충돌을 확인한다.
  const changed = { ...source, suspectRows: [{ ...source.suspectRows[0], action: '투여중지' }] as typeof source.suspectRows };
  expect(reconcileCaseClarifications(source, changed, ids).editQuestionItems?.[0].status).toBe('reopened');
});

test('review gate distinguishes open questions from deferred or answered questions', () => {
 const items = [
  { id: 'a', question: '확인?', options: [], status: 'open' as const },
  { id: 'b', question: '보류?', options: [], status: 'deferred' as const },
  { id: 'c', question: '답변?', options: [], status: 'answered' as const },
 ];
 expect(reviewOpenQuestions(items).map(q => q.id)).toEqual(['a']);
});

test('changed suspect selection reopens the attribution answer', () => {
 const source = createBlankCase();
 source.suspectRows = [{drug:'약 A'}] as typeof source.suspectRows;
 source.editQuestionItems = [{id:'q',question:'어느 약?',options:[],slot:'attribution',selectedOption:'약 A',selectedOptions:['약 A'],status:'answered',resolved:true}];
 const ids = normalizeClarificationQuestions(source.editQuestionItems).map(q => q.id);
 const changed = {...source,suspectRows:[{drug:'약 B'}] as typeof source.suspectRows};
 expect(reconcileCaseClarifications(source,changed,ids).editQuestionItems?.[0].status).toBe('reopened');
});
test('untargeted onset answer reopens when a date changes', () => {
 const source = createBlankCase();
 source.adrRows = [{term:'발진',startDate:'2026-12-01'}] as typeof source.adrRows;
 source.editQuestionItems = [{id:'q',question:'발현일?',options:[],slot:'onset',selectedOption:'2026-12-01',status:'answered',resolved:true}];
 const ids = normalizeClarificationQuestions(source.editQuestionItems).map(q => q.id);
 const changed = {...source,adrRows:[{term:'발진',startDate:'2026-12-02'}] as typeof source.adrRows};
 expect(reconcileCaseClarifications(source,changed,ids).editQuestionItems?.[0].status).toBe('reopened');
});

test('a completed answer reopens when the operation adds the alternative cause it denied', () => {
 const base = createBlankCase();
 base.detail = '합성약 A 투여 후 발진. 병용약 B 없음.';
 base.suspectRows = [{ drug: '합성약 A', startDate: '', endDate: '' }] as typeof base.suspectRows;
 base.adrRows = [{ term: '발진', startDate: '', endDate: '', sae: '비중대' }] as typeof base.adrRows;
 base.editQuestionItems = [{
  id: 'q', question: '발진의 다른 원인으로 병용약 B가 있나요?', options: [],
  slot: 'alternative_cause', targetDrug: '병용약 B', targetAdr: '발진',
  selectedOption: '병용약 B 없음', answerValue: { kind: 'alternative_cause', value: 'none' },
  status: 'answered', resolved: true,
 }];
 const withB = { ...base, concomRows: [{ drug: '병용약 B' }] as typeof base.concomRows };
 const applied = appliedClarificationAnswerIds(base, withB);
 expect(applied).toHaveLength(1);
 expect(reconcileCaseClarifications(base, withB, applied).editQuestionItems?.[0].status).toBe('reopened');
 // 적용 ID를 넘기지 않아도 같은 충돌은 행 변경 감지로 다시 열려야 한다.
 expect(reconcileCaseClarifications(base, withB).editQuestionItems?.[0].status).toBe('reopened');
 // 새 병용약이 실제로 답과 일치하면 유지한다.
 const matching = { ...base, editQuestionItems: [{ ...base.editQuestionItems[0], selectedOption: '병용약 B', answerValue: { kind: 'alternative_cause' as const, value: 'other_drug' as const } }] };
 const matchingApplied = appliedClarificationAnswerIds(matching, { ...matching, concomRows: [{ drug: '병용약 B' }] as typeof base.concomRows });
 expect(reconcileCaseClarifications(matching, { ...matching, concomRows: [{ drug: '병용약 B' }] as typeof base.concomRows }, matchingApplied).editQuestionItems?.[0].status).toBe('answered');
});

test('only answers whose target changed are treated as applied this operation', () => {
 const base = createBlankCase();
 base.detail = '합성약 A 투여 후 발진.';
 base.suspectRows = [{ drug: '합성약 A', startDate: '', endDate: '' }, { drug: '합성약 C', startDate: '', endDate: '' }] as typeof base.suspectRows;
 base.adrRows = [{ term: '발진', startDate: '2026-12-01', endDate: '', sae: '비중대' }] as typeof base.adrRows;
 base.editQuestionItems = [
  { id: 'alt', question: '발진의 다른 원인으로 병용약 B가 있나요?', options: [], slot: 'alternative_cause', targetDrug: '병용약 B', targetAdr: '발진', selectedOption: '병용약 B 없음', answerValue: { kind: 'alternative_cause' as const, value: 'none' as const }, status: 'answered', resolved: true },
  { id: 'date', question: '발진 발현일?', options: [], slot: 'onset', targetAdr: '발진', selectedOption: '2026-12-01', status: 'answered', resolved: true },
  { id: 'action', question: '합성약 C 중단?', options: [], slot: 'drug_action', targetDrug: '합성약 C', selectedOption: '유지', answerValue: { kind: 'drug_action' as const, value: 'continued' as const }, status: 'answered', resolved: true },
 ];
 const next = {
  ...base,
  concomRows: [{ drug: '병용약 B' }] as typeof base.concomRows,
  // 합성약 C의 조치는 그대로 두고 합성약 A만 바꾼다. 무관한 답변은 적용 대상이 아니다.
  suspectRows: [{ drug: '합성약 A', startDate: '', endDate: '', action: '투여중지' }, { drug: '합성약 C', startDate: '', endDate: '' }] as typeof base.suspectRows,
 };
 const applied = appliedClarificationAnswerIds(base, next);
 expect(applied).toHaveLength(1);
 expect(applied[0]).toBe(normalizeClarificationQuestions(base.editQuestionItems).find(q => q.question.includes('병용약 B'))?.id);
 expect(reconcileCaseClarifications(base, next, applied).editQuestionItems?.map(q => q.status)).toEqual(['reopened', 'answered', 'answered']);
});

test('matching answers and unrelated edits stay answered while a body-only rewrite is checked', () => {
 const base = createBlankCase();
 base.detail = '합성약 A 투여 후 발진. 병용약 B 없음.';
 base.suspectRows = [{ drug: '합성약 A', startDate: '', endDate: '' }] as typeof base.suspectRows;
 base.adrRows = [{ term: '발진', startDate: '2026-12-01', endDate: '', sae: '비중대' }] as typeof base.adrRows;
 base.editQuestionItems = [
  { id: 'alt', question: '발진의 다른 원인으로 병용약 B가 있나요?', options: [], slot: 'alternative_cause', targetDrug: '병용약 B', targetAdr: '발진', selectedOption: '병용약 B 없음', answerValue: { kind: 'alternative_cause' as const, value: 'none' as const }, status: 'answered', resolved: true },
  { id: 'date', question: '발진 발현일?', options: [], slot: 'onset', targetAdr: '발진', selectedOption: '2026-12-01', status: 'answered', resolved: true },
 ];
 const unrelated = { ...base, title: '합성 제목', rawEmr: '추적 관찰 중.' };
 expect(appliedClarificationAnswerIds(base, unrelated)).toEqual([]);
 expect(reconcileCaseClarifications(base, unrelated).editQuestionItems?.map(q => q.status)).toEqual(['answered', 'answered']);
 const bodyOnly = { ...base, detail: base.detail + ' 2026-12-01 외래에서 확인.' };
 expect(appliedClarificationAnswerIds(base, bodyOnly)).toEqual([]);
 expect(reconcileCaseClarifications(base, bodyOnly).editQuestionItems?.map(q => q.status)).toEqual(['answered', 'answered']);
 // 대상 없는 날짜 질문은 적용 답변으로 넘겨도 행 날짜 변경을 놓치지 않는다.
 const untargeted = createBlankCase();
 untargeted.adrRows = [{ term: '발진', startDate: '2026-12-01' }] as typeof untargeted.adrRows;
 untargeted.editQuestionItems = [{ id: 'u', question: '발현일?', options: [], slot: 'onset', selectedOption: '2026-12-01', status: 'answered', resolved: true }];
 const dateChanged = { ...untargeted, adrRows: [{ term: '발진', startDate: '2026-12-02' }] as typeof untargeted.adrRows };
 const untargetedApplied = appliedClarificationAnswerIds(untargeted, dateChanged);
 expect(untargetedApplied).toHaveLength(1);
 expect(reconcileCaseClarifications(untargeted, dateChanged, untargetedApplied).editQuestionItems?.[0].status).toBe('reopened');
});

test('single and bulk structured proposal application reopen the denied alternative cause', () => {
 const base = createBlankCase();
 base.detail = '합성약 A 투여 후 발진. 병용약 B 없음.';
 base.suspectRows = [{ drug: '합성약 A', startDate: '', endDate: '', action: '용량변경없음' }] as typeof base.suspectRows;
 base.adrRows = [{ term: '발진', startDate: '2026-12-01', endDate: '', sae: '비중대' }] as typeof base.adrRows;
 base.editQuestionItems = [{
  id: 'alt', question: '발진의 다른 원인으로 병용약 B가 있나요?', options: [],
  slot: 'alternative_cause', targetDrug: '병용약 B', targetAdr: '발진',
  selectedOption: '병용약 B 없음', answerValue: { kind: 'alternative_cause' as const, value: 'none' as const },
  status: 'answered', resolved: true,
 }];
 const proposal: StructuredProposal = {
  id: 'prop_concom', kind: 'concom', label: '병용약 표', summary: '병용약 B 추가', applied: false,
  payload: {
   concomRows: [{
    drug: '병용약 B', dose: '', freq: '', interval: '', startDate: '', endDate: '',
    indication: '', action: '용량변경없음', note: '',
   }],
  },
 };
 const single = applyStructuredProposal({ ...base, pendingProposals: [proposal] }, proposal);
 const singleApplied = appliedClarificationAnswerIds(base, single);
 expect(reconcileCaseClarifications(base, single, singleApplied).editQuestionItems?.[0].status).toBe('reopened');

 const extra: StructuredProposal = {
  id: 'prop_title', kind: 'title', label: '제목', summary: '제목 제안', applied: false,
  payload: { title: '합성 제목' },
 };
 const bulk = applyAllStructuredProposals({ ...base, pendingProposals: [extra, proposal] });
 const bulkApplied = appliedClarificationAnswerIds(base, bulk);
 expect(reconcileCaseClarifications(base, bulk, bulkApplied).editQuestionItems?.[0].status).toBe('reopened');
});

test('an alternative-cause denial without targetDrug reopens when the named drug appears', () => {
 const base = createBlankCase();
 base.detail = '합성약 A 투여 후 발진. 병용약 B 없음.';
 base.suspectRows = [{ drug: '합성약 A', startDate: '', endDate: '' }] as typeof base.suspectRows;
 base.adrRows = [{ term: '발진', startDate: '2026-12-01', endDate: '', sae: '비중대' }] as typeof base.adrRows;
 base.editQuestionItems = [
  {
   id: 'alt', question: '발진의 다른 원인으로 병용약 B가 있나요?', options: [],
   slot: 'alternative_cause', targetAdr: '발진',
   selectedOption: '병용약 B 없음', answerValue: { kind: 'alternative_cause', value: 'none' },
   status: 'answered', resolved: true,
  },
  {
   id: 'date', question: '발진 발현일?', options: [], slot: 'onset', targetAdr: '발진',
   selectedOption: '2026-12-01', status: 'answered', resolved: true,
  },
 ];
 const withB = { ...base, concomRows: [{ drug: '병용약 B' }] as typeof base.concomRows };
 const applied = appliedClarificationAnswerIds(base, withB);
 // 정규화가 질문 ID를 다시 만들 수 있으므로 같은 정규화 결과의 ID와 비교한다.
 const normalizedIds = normalizeClarificationQuestions(base.editQuestionItems).map(q => q.id);
 expect(applied).toEqual([normalizedIds[0]]);
 expect(reconcileCaseClarifications(base, withB, applied).editQuestionItems?.map(q => q.status)).toEqual(['reopened', 'answered']);
 // 적용 ID를 넘기지 않아도 대체원인 값 비교로 같은 충돌을 잡는다.
 expect(reconcileCaseClarifications(base, withB).editQuestionItems?.map(q => q.status)).toEqual(['reopened', 'answered']);
 // 무관한 병용약 C 추가와 값이 일치하는 날짜 답변은 기존 상태를 유지한다.
 const withC = { ...base, concomRows: [{ drug: '병용약 C' }] as typeof base.concomRows };
 expect(appliedClarificationAnswerIds(base, withC)).toEqual([]);
 expect(reconcileCaseClarifications(base, withC).editQuestionItems?.map(q => q.status)).toEqual(['answered', 'answered']);
});

test('single and bulk proposals reopen the denial when targetDrug is absent', () => {
 const base = createBlankCase();
 base.detail = '합성약 A 투여 후 발진. 병용약 B 없음.';
 base.suspectRows = [{ drug: '합성약 A', startDate: '', endDate: '', action: '용량변경없음' }] as typeof base.suspectRows;
 base.adrRows = [{ term: '발진', startDate: '2026-12-01', endDate: '', sae: '비중대' }] as typeof base.adrRows;
 base.editQuestionItems = [{
  id: 'alt', question: '발진의 다른 원인으로 병용약 B가 있나요?', options: [],
  slot: 'alternative_cause', targetAdr: '발진',
  selectedOption: '병용약 B 없음', answerValue: { kind: 'alternative_cause' as const, value: 'none' as const },
  status: 'answered', resolved: true,
 }];
 const proposal: StructuredProposal = {
  id: 'prop_concom', kind: 'concom', label: '병용약 표', summary: '병용약 B 추가', applied: false,
  payload: {
   concomRows: [{
    drug: '병용약 B', dose: '', freq: '', interval: '', startDate: '', endDate: '',
    indication: '', action: '용량변경없음', note: '',
   }],
  },
 };
 const single = applyStructuredProposal({ ...base, pendingProposals: [proposal] }, proposal);
 expect(reconcileCaseClarifications(base, single, appliedClarificationAnswerIds(base, single)).editQuestionItems?.[0].status).toBe('reopened');

 const extra: StructuredProposal = {
  id: 'prop_title', kind: 'title', label: '제목', summary: '제목 제안', applied: false,
  payload: { title: '합성 제목' },
 };
 const bulk = applyAllStructuredProposals({ ...base, pendingProposals: [extra, proposal] });
 expect(reconcileCaseClarifications(base, bulk, appliedClarificationAnswerIds(base, bulk)).editQuestionItems?.[0].status).toBe('reopened');
});

test('reopens a drug-existence denial but keeps a causality-only exclusion', () => {
 const denied = createBlankCase();
 denied.detail = '합성약 A 투여 후 발진. 병용약 B 없음.';
 denied.suspectRows = [{ drug: '합성약 A', startDate: '', endDate: '' }] as typeof denied.suspectRows;
 denied.adrRows = [{ term: '발진', startDate: '2026-12-01', endDate: '', sae: '비중대' }] as typeof denied.adrRows;
 denied.editQuestionItems = [{
  id: 'alt', question: '발진의 다른 원인으로 병용약 B가 있나요?', options: [],
  slot: 'alternative_cause', targetAdr: '발진',
  selectedOption: '병용약 B 없음',
  status: 'answered', resolved: true,
 }];
 const deniedWithB = { ...denied, concomRows: [{ drug: '병용약 B' }] as typeof denied.concomRows };
 // 존재를 부정한 답변은 B가 새로 생기면서 답변 근거가 실제로 달라진다.
 const deniedApplied = appliedClarificationAnswerIds(denied, deniedWithB);
 expect(deniedApplied).toHaveLength(1);
 expect(reconcileCaseClarifications(denied, deniedWithB, deniedApplied).editQuestionItems?.[0].status).toBe('reopened');

 // 이미 B를 복용한 사실을 인정하고 원인에서만 배제한 답변은 존재 근거가 바뀌지 않는다.
 const excluded = createBlankCase();
 excluded.detail = '합성약 A 투여 후 발진. 병용약 B는 복용했으나 발진 원인에서는 배제함.';
 excluded.suspectRows = [{ drug: '합성약 A', startDate: '', endDate: '' }] as typeof excluded.suspectRows;
 excluded.concomRows = [{ drug: '병용약 B' }] as typeof excluded.concomRows;
 excluded.adrRows = [{ term: '발진', startDate: '2026-12-01', endDate: '', sae: '비중대' }] as typeof excluded.adrRows;
 excluded.editQuestionItems = [{
  id: 'alt', question: '발진의 다른 원인으로 병용약 B가 있나요?', options: [],
  slot: 'alternative_cause', targetAdr: '발진',
  selectedOption: '복용했으나 발진 원인에서는 배제함',
  status: 'answered', resolved: true,
 }];
 const excludedWithC = {
  ...excluded,
  concomRows: [{ drug: '병용약 B' }, { drug: '병용약 C' }] as typeof excluded.concomRows,
 };
 // 무관한 C 추가는 B의 존재 근거를 바꾸지 않으므로 적용 답변으로 잡히지 않는다.
 expect(appliedClarificationAnswerIds(excluded, excludedWithC)).toEqual([]);
 expect(reconcileCaseClarifications(excluded, excludedWithC).editQuestionItems?.[0].status).toBe('answered');
 expect(reconcileCaseClarifications(excluded, excludedWithC, []).editQuestionItems?.[0].status).toBe('answered');
});

test('saved structured none still follows the answer text for causality exclusions', () => {
 const excludedText = '복용했으나 발진 원인에서는 배제함';
 const excludedOption = {
  label: excludedText,
  value: excludedText,
  structuredValue: { kind: 'alternative_cause' as const, value: 'none' as const },
 };
 const makeSaved = (structured: boolean) => {
  const c = createBlankCase();
  c.detail = '합성약 A 투여 후 발진. 병용약 B는 복용했으나 발진 원인에서는 배제함.';
  c.suspectRows = [{ drug: '합성약 A', startDate: '', endDate: '' }] as typeof c.suspectRows;
  c.concomRows = [{ drug: '병용약 B' }] as typeof c.concomRows;
  c.adrRows = [{ term: '발진', startDate: '2026-12-01', endDate: '', sae: '비중대' }] as typeof c.adrRows;
  c.editQuestionItems = [{
   id: 'alt', question: '발진의 다른 원인으로 병용약 B가 있나요?',
   options: structured ? [excludedOption] : [],
   slot: 'alternative_cause', targetAdr: '발진', status: 'open', resolved: false,
  }];
  const items = setClarificationAnswer(
   c.editQuestionItems,
   'alt',
   excludedText,
   structured ? excludedOption.structuredValue : undefined,
  );
  return { ...c, editQuestionItems: items };
 };
 const direct = makeSaved(false);
 const structured = makeSaved(true);
 expect(direct.editQuestionItems?.[0].answerValue).toBeUndefined();
 expect(structured.editQuestionItems?.[0].answerValue).toEqual({ kind: 'alternative_cause', value: 'none' });

 // 직접 입력과 structuredValue none 선택 모두 문구가 존재를 인정하고 원인만 배제하면
 // 무관한 C 추가로 다시 열리지 않는다.
 for (const saved of [direct, structured]) {
  const withC = {
   ...saved,
   concomRows: [{ drug: '병용약 B' }, { drug: '병용약 C' }] as typeof saved.concomRows,
  };
  expect(appliedClarificationAnswerIds(saved, withC)).toEqual([]);
  expect(reconcileCaseClarifications(saved, withC).editQuestionItems?.[0].status).toBe('answered');
 }

 // 반대로 '병용약 B 없음'은 structuredValue none이 붙어도 존재 부정이므로
 // B가 새로 추가되면 다시 연다.
 const denialText = '병용약 B 없음';
 const denialOption = {
  label: denialText,
  value: denialText,
  structuredValue: { kind: 'alternative_cause' as const, value: 'none' as const },
 };
 const denialBase = createBlankCase();
 denialBase.detail = '합성약 A 투여 후 발진. 병용약 B 없음.';
 denialBase.suspectRows = [{ drug: '합성약 A', startDate: '', endDate: '' }] as typeof denialBase.suspectRows;
 denialBase.adrRows = [{ term: '발진', startDate: '2026-12-01', endDate: '', sae: '비중대' }] as typeof denialBase.adrRows;
 denialBase.editQuestionItems = [{
  id: 'alt', question: '발진의 다른 원인으로 병용약 B가 있나요?', options: [denialOption],
  slot: 'alternative_cause', targetAdr: '발진', status: 'open', resolved: false,
 }];
 const denied = {
  ...denialBase,
  editQuestionItems: setClarificationAnswer(
   denialBase.editQuestionItems,
   'alt',
   denialText,
   denialOption.structuredValue,
  ),
 };
 const deniedWithB = { ...denied, concomRows: [{ drug: '병용약 B' }] as typeof denied.concomRows };
 expect(reconcileCaseClarifications(denied, deniedWithB).editQuestionItems?.[0].status).toBe('reopened');
});

test('reads relation-only absence as causality exclusion, not drug absence', () => {
 // '관련 없음'은 발진과의 관계를 부정할 뿐 병용약 B의 존재를 부정하지 않는다.
 // 직접 입력과 structuredValue none 선택을 실제 저장 진입점(setClarificationAnswer)으로
 // 저장한 뒤 무관한 C를 추가해도 둘 다 answered로 남아야 한다.
 const exclusionText = '병용약 B와 발진은 관련 없음';
 const exclusionOption = {
  label: exclusionText,
  value: exclusionText,
  structuredValue: { kind: 'alternative_cause' as const, value: 'none' as const },
 };
 const makeSaved = (structured: boolean) => {
  const c = createBlankCase();
  c.detail = '합성약 A 투여 후 발진. 병용약 B와 발진은 관련 없음.';
  c.suspectRows = [{ drug: '합성약 A', startDate: '', endDate: '' }] as typeof c.suspectRows;
  c.concomRows = [{ drug: '병용약 B' }] as typeof c.concomRows;
  c.adrRows = [{ term: '발진', startDate: '2026-12-01', endDate: '', sae: '비중대' }] as typeof c.adrRows;
  c.editQuestionItems = [{
   id: 'alt', question: '발진의 다른 원인으로 병용약 B가 있나요?',
   options: structured ? [exclusionOption] : [],
   slot: 'alternative_cause', targetAdr: '발진', status: 'open', resolved: false,
  }];
  const items = setClarificationAnswer(
   c.editQuestionItems,
   'alt',
   exclusionText,
   structured ? exclusionOption.structuredValue : undefined,
  );
  return { ...c, editQuestionItems: items };
 };

 for (const saved of [makeSaved(false), makeSaved(true)]) {
  const withC = {
   ...saved,
   concomRows: [{ drug: '병용약 B' }, { drug: '병용약 C' }] as typeof saved.concomRows,
  };
  expect(appliedClarificationAnswerIds(saved, withC)).toEqual([]);
  expect(reconcileCaseClarifications(saved, withC).editQuestionItems?.[0].status).toBe('answered');
  expect(reconcileCaseClarifications(saved, withC, []).editQuestionItems?.[0].status).toBe('answered');
 }

 // 대조 사례: '병용약 B 없음'은 약물 존재 자체를 부정하므로 B가 새로 추가되면 다시 연다.
 const denialText = '병용약 B 없음';
 const denialBase = createBlankCase();
 denialBase.detail = '합성약 A 투여 후 발진. 병용약 B 없음.';
 denialBase.suspectRows = [{ drug: '합성약 A', startDate: '', endDate: '' }] as typeof denialBase.suspectRows;
 denialBase.adrRows = [{ term: '발진', startDate: '2026-12-01', endDate: '', sae: '비중대' }] as typeof denialBase.adrRows;
 denialBase.editQuestionItems = [{
  id: 'alt', question: '발진의 다른 원인으로 병용약 B가 있나요?', options: [exclusionOption],
  slot: 'alternative_cause', targetAdr: '발진', status: 'open', resolved: false,
 }];
 const denied = {
  ...denialBase,
  editQuestionItems: setClarificationAnswer(
   denialBase.editQuestionItems,
   'alt',
   denialText,
   exclusionOption.structuredValue,
  ),
 };
 const deniedWithB = { ...denied, concomRows: [{ drug: '병용약 B' }] as typeof denied.concomRows };
 expect(reconcileCaseClarifications(denied, deniedWithB).editQuestionItems?.[0].status).toBe('reopened');
});

test('표현이 조금 다른 동일 의미 의심약 attribution 질문은 병합·정규화 시 중복 생성되지 않고 보류·답변 상태를 유지한다', () => {
 const first = {
  id: '',
  question: '이 사례에서 주 의심약은 어느 약물인가요?',
  slot: 'attribution',
  targetAdr: '발진',
  evidenceQuote: '합성약 A, 합성약 B 투여 후 발진',
  status: 'deferred' as const,
  resolved: false,
  options: [
   { label: '합성약 A', value: '합성약 A' },
   { label: '합성약 B', value: '합성약 B' },
  ],
 };
 const rephrased = {
  id: '',
  question: '발진의 원인 의심약을 선택해 주세요.',
  slot: 'attribution',
  targetAdr: '발진',
  evidenceQuote: '발진 발생 전 투여 약물',
  status: 'open' as const,
  resolved: false,
  options: [
   { label: '합성약 B (200mg)', value: '합성약 B' },
   { label: '합성약 A (100mg)', value: '합성약 A' },
  ],
 };
 const merged = mergeClarificationQuestions([first], [rephrased]);
 expect(merged).toHaveLength(1);
 expect(merged[0].status).toBe('deferred');

 const normalized = normalizeClarificationQuestions([first, rephrased]);
 expect(normalized).toHaveLength(1);
 expect(normalized[0].status).toBe('deferred');
});
