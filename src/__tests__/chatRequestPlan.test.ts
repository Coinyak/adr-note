import { act, cleanup } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import type { ChatScope, ChatStructuredContext, ReportConfig } from '../types/adr';
import * as db from '../services/tauri/meddra';
import * as lit from '../services/tauri/literature';
import { parseChatRuleCommand, resolveLocalChatAction } from '../domain/chatActions';
import { makeCase, makeConfig, setupWithStatefulChat } from './support/useAiWorkflowHarness';

afterEach(() => { cleanup(); vi.restoreAllMocks(); });

const terms = ['Nausea', 'Headache', 'Acute bronchitis', 'Dizziness'];
const activeRule = '약어는 처음 한 번 풀어 쓴다.';
const context: ChatStructuredContext = {
  mentionedConditions: ['합성진단표지'], mentionedDrugs: ['합성약제표지'],
  document: { title: '합성문서표지', detailLength: 40, stage: 1, adrCount: 1, suspectCount: 1, concomCount: 0, reviewStale: false },
};
function setup(scope: ChatScope = 'ask') {
  const curCase = makeCase({
    detail: '합성본문표지 2026-09-15 투여하고 2026-09-17 발진이 발생함.',
    opinion: '합성의견표지', title: '합성문서표지', isBlank: false,
    adrRows: [{ term: '발진', startDate: '2026-09-17', endDate: '', timeNote: '', outcome: '', sae: '', action: '', meddra: '' }],
    suspectRows: [{
      drug: '합성약제표지', startDate: '2026-09-15', endDate: '', kpicQuery: '', dose: '', doseNote: '',
      freq: '', interval: '', indication: '', meddraCode: '', action: '', rechallenge: '', lot: '',
    }],
  });
  const reportConfig = makeConfig({ customRules: [{ id: 'one', text: activeRule, enabled: true }] });
  const rows = terms.flatMap((term, i) => ['ko', 'en'].map((lang) => ({
    code: String(10999001 + i), ptCode: String(10999001 + i), currency: 'Y', lang,
    term: lang === 'en' ? term : i === 0 ? '오심' : '합성항목' + i,
  })));
  vi.spyOn(db, 'getMeddraStatusSafe').mockResolvedValue({ koCount: 4, enCount: 4, totalCount: 8 });
  const search = vi.spyOn(db, 'searchMeddraSafe').mockImplementation(async (q) =>
    rows.filter((r) => r.term === q || r.code === q) as db.MeddraSearchHit[]);
  vi.spyOn(lit, 'fetchLiteratureSafe').mockResolvedValue([]);
  const update = vi.fn((_config: ReportConfig) => {});
  const temporary = vi.fn();
  const send = vi.fn(async (opts: { systemPrompt: string; userPrompt: string; actionLabel?: string }) => ({
    ok: true as const, data: { reply: opts.actionLabel === 'MedDRA 용어 해석' ? '{"items":[]}' : '합성 답변', providerUsed: 'stub', phiMasked: false },
  }));
  const view = setupWithStatefulChat({
    curCase, reportConfig, chatScope: scope, sendChatRequest: send, updateReportConfig: update, setReportScopedRules: temporary,
  });
  view.options.latestSettingsRef.current.reportConfig = reportConfig;
  const last = () => view.chatThreadsRef.current[0].messages.slice(-1)[0];
  const ask = async (text: string) => {
    await act(async () => { await view.result.current.handleSendChat(text, [], [], [], { structuredContext: context }); });
    return last();
  };
  const choose = (id: string) => act(async () => { view.result.current.handleResolveChatChoice(id, 'rule_save', '저장'); });
  return { ...view, ask, choose, last, search, send, temporary, update };
}

test.each(['이거 메드라좀', '메드라좀', '메드라 코드좀', '이거 메드라 코드좀'])('단순 목록의 지시문을 검색하지 않고 매번 같은 표를 반환한다 · %s', async (line) => {
  const h = setup();
  for (const sep of [', ', '\n']) {
    const reply = await h.ask(terms.join(sep) + '\n\n' + line);
    expect(reply.meddraTable?.rows.map((r) => r.original)).toEqual(terms);
    expect(h.search.mock.calls.map(([q]) => q)).not.toContain(line);
    expect(h.send).not.toHaveBeenCalled();
  }
});

test.each(['규칙 알려줘', '현재 규칙은 뭐야?', '날짜 확인해줘', '이 보고서의 의심약이 뭐야?', '한 줄로', '영어로', '좀 더 자세히'])('검색 뒤 새 요청을 검색어로 사용하지 않는다 · %s', async (q) => {
  const h = setup();
  expect((await h.ask('오심 메드라 코드 알려줘')).meddraTable).toBeDefined();
  h.search.mockClear();
  const next = await h.ask(q);
  expect(next.meddraTable).toBeUndefined();
  expect(h.search).not.toHaveBeenCalled();
  if (q.includes('규칙')) expect(next.text).toContain(activeRule);
  if (q.includes('의심약')) expect(h.send.mock.calls[0][0].systemPrompt).toContain('합성본문표지');
});

test.each(['앞으로 모든 보고서에 존댓말을 적용하면 어떤 장단점이 있어?', '이 보고서에 뭘 추가하면 좋을까?', '보고서에 날짜를 어디에 넣어야 하나요?', '보고서에 존댓말을 쓰면 어때', '앞으로 모든 보고서에 존댓말을 쓰면 어때 보여', '이 보고서에서만 약어를 금지하면 뭐가 달라지는지 설명해줘'])('쓰기에서도 조언 요청은 문서 변경 권한이 없다 · %s', async (q) => {
  const h = setup('write');
  await h.ask(q);
  expect(h.callAiWithAdrJsonRetry).not.toHaveBeenCalled();
  expect(h.updateCaseById).not.toHaveBeenCalled();
  expect(h.update).not.toHaveBeenCalled();
  expect(h.temporary).not.toHaveBeenCalled();
  expect(h.send).toHaveBeenCalledOnce();
});

test.each(['이', '현재', '이번', '해당', '방금 올린'])('보고서 질문에 실제 본문을 포함한다 · %s', async (prefix) => {
  const h = setup();
  await h.ask(prefix + ' 보고서에서 발진이 언제 시작됐어?');
  expect(h.send.mock.calls[0][0].systemPrompt).toContain('합성본문표지');
});

test.each(['“발진”이란 무슨 뜻이야?', '아스피린의 흔한 부작용은 뭐야?'])('일반 질문에 문서와 장문 원문·표 정보를 보내지 않는다 · %s', async (q) => {
  const h = setup();
  await h.ask(q);
  const prompt = h.send.mock.calls[0][0].systemPrompt;
  for (const key of ['본문', '의견', '진단', '약제', '문서']) expect(prompt).not.toContain('합성' + key + '표지');
});

test('날짜 값과 두 날짜 간격을 대조 결과와 구별한다', async () => {
  const h = setup();
  expect((await h.ask('이 보고서에서 발현일이 언제인지 확인해줘')).text).toContain('2026-09-17');
  expect((await h.ask('이 보고서의 발현일과 투여 시작일 사이가 며칠인지 확인해줘')).text).toContain('2일');
  expect((await h.ask('이 보고서 날짜가 맞는지 확인해줘')).text).toContain('불일치가 없어요');
  expect(h.send).not.toHaveBeenCalled();
});

test('규칙과 빈칸을 함께 조회하고 요약이 남으면 근거와 질문을 모두 넘긴다', async () => {
  const h = setup();
  const local = await h.ask('현재 작성 규칙과 이 보고서의 빈칸을 알려줘');
  expect(local.text).toContain(activeRule);
  expect(local.fieldJumps?.length).toBeGreaterThan(0);
  expect(h.send).not.toHaveBeenCalled();
  const mixed = '날짜가 맞는지 확인하고 이 보고서의 핵심을 세 줄로 요약해줘';
  await h.ask(mixed);
  expect(h.send.mock.calls[0][0].userPrompt).toContain(mixed);
  expect(h.send.mock.calls[0][0].systemPrompt).toContain('[로컬 조회 · 날짜 확인]');
  await h.ask('현재 작성 규칙을 알려주고 예문도 하나 보여줘');
  expect(h.send.mock.calls[1][0].systemPrompt).toContain(activeRule);
});

test.each([' 쓰고 발진이 언제 시작됐는지 알려줘', ' 써줘. 이 보고서의 의심약도 알려줘.', ' 쓰고 이 보고서의 빈칸을 알려줘'])('공통 규칙만 저장하고 나머지 요청을 한 번 처리한다 · %s', async (tail) => {
  const h = setup('write');
  const card = await h.ask('앞으로 모든 보고서는 존댓말로' + tail);
  expect(card.ruleConfirm?.text).not.toContain('알려줘');
  expect(card.ruleConfirm?.remainingRequest).toContain('알려줘');
  expect(h.update).not.toHaveBeenCalled();
  await h.choose(card.id);
  await h.choose(card.id);
  expect(h.update).toHaveBeenCalledOnce();
  expect(h.update.mock.calls[0][0].customRules[0].text).not.toContain('알려줘');
  if (tail.includes('빈칸')) expect(h.last().fieldJumps?.length).toBeGreaterThan(0);
  else expect(h.send).toHaveBeenCalledOnce();
});

test('이번 보고서 규칙과 한 번만 답할 질문을 나누고 질문 모드는 바꾸지 않는다', async () => {
  for (const scope of ['write', 'ask'] as const) {
    const h = setup(scope);
    await h.ask('이번 보고서만 간결하게 쓰고 발진이 언제 시작됐는지 알려줘');
    if (scope === 'write') expect(h.temporary).toHaveBeenCalledWith(h.curCase.id, ['간결하게']);
    else expect(h.temporary).not.toHaveBeenCalled();
    expect(h.send).toHaveBeenCalledOnce();
    expect(h.update).not.toHaveBeenCalled();
  }
});

test.each([
  '앞으로 모든 보고서는 존댓말로 써주세요. 발현일이 언제인지 알려주세요.',
  '발현일이 언제인지 알려주세요. 앞으로 모든 보고서는 존댓말로 써주세요.',
  '앞으로 모든 보고서는 존댓말로 써주세요.\n발현일이 언제인지 알려주세요.',
  '발현일이 언제인지 알려주고 앞으로 모든 보고서는 존댓말로 써주세요.',
  '앞으로 모든 보고서는 존댓말로 써주세요 그리고 발현일이 언제인지 알려주세요.',
])('문장 순서와 연결 방식이 바뀌어도 질문을 저장하지 않는다 · %s', (source) => {
  const parsed = parseChatRuleCommand(source);
  expect(parsed?.scope).toEqual('global');
  expect(parsed?.text).toContain('존댓말');
  expect(parsed?.text).not.toContain('발현일');
  expect(parsed?.remainingRequest).toContain('발현일');
});

test('날짜가 누락되거나 여러 행이면 기간을 추측하지 않는다', () => {
  const { curCase } = setup();
  const question = '발현일과 투여 시작일 사이가 며칠인지 확인해줘';
  for (const adrRows of [[], [...curCase.adrRows, ...curCase.adrRows], [{ ...curCase.adrRows[0], startDate: '2026-02-30' }]]) {
    const action = resolveLocalChatAction(question, [], { ...curCase, adrRows });
    expect(action?.reply).toContain('특정해야');
    expect(action?.reply).not.toContain('일입니다');
  }
});

test.each(['edit', 'review'] as const)('조언은 %s 단계에서도 답변만 보낸다', async (scope) => {
  const h = setup(scope);
  await h.ask('이 보고서에 뭘 추가하면 좋을까?');
  expect(h.send).toHaveBeenCalledOnce();
  expect(h.callAiWithAdrJsonRetry).not.toHaveBeenCalled();
  expect(h.updateCaseById).not.toHaveBeenCalled();
});

test('이번 보고서 규칙 처리 뒤 로컬 조회도 한 번만 이어간다', async () => {
  const h = setup('write');
  const reply = await h.ask('이번 보고서만 간결하게 쓰고 이 보고서의 빈칸을 알려줘');
  expect(h.temporary).toHaveBeenCalledWith(h.curCase.id, ['간결하게']);
  expect(reply.fieldJumps?.length).toBeGreaterThan(0);
  expect(h.send).not.toHaveBeenCalled();
});
