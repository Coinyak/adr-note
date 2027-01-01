import { act, cleanup } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import type { ChatScope, ChatStructuredContext, ReportConfig } from '../types/adr';
import * as db from '../services/tauri/meddra';
import * as lit from '../services/tauri/literature';
import { refersToReport, requestsDocumentAction } from '../domain/chatRequest';
import { isMeddraLookupRequest, parseChatRuleCommand, resolveLocalChatAction, resolveMeddraFollowUp } from '../domain/chatActions';
import { makeCase, makeConfig, setupWithStatefulChat } from './support/useAiWorkflowHarness';

afterEach(() => { cleanup(); vi.restoreAllMocks(); });

const terms = ['Nausea', 'Headache', 'Acute bronchitis', 'Dizziness'];
const activeRule = '약어는 처음 한 번 풀어 쓴다.';
const context: ChatStructuredContext = {
  mentionedConditions: ['합성진단표지'], mentionedDrugs: ['합성약제표지'],
  document: { title: '합성문서표지', detailLength: 40, stage: 1, adrCount: 1, suspectCount: 1, concomCount: 0, reviewStale: false },
};
function setup(scope: ChatScope = 'ask', responses: string[] = []) {
  const curCase = makeCase({
    detail: '합성본문표지 2026-09-15 투여하고 2026-09-17 발진이 발생함.',
    rawEmr: '합성원문표지 '.repeat(1400),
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
    ok: true as const, data: { reply: responses.shift() ?? (opts.actionLabel === 'MedDRA 용어 해석' ? '{"items":[]}' : '합성 답변'), providerUsed: 'stub', phiMasked: false },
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

test.each(['앞으로 모든 보고서에 존댓말을 적용하면 어떤 장단점이 있어?', '이 보고서에 뭘 추가하면 좋을까?', '보고서에 날짜를 어디에 넣어야 하나요?', '보고서에 존댓말을 쓰면 어때', '보고서는 어떻게 작성해?', '앞으로 모든 보고서에 존댓말을 쓰면 어때 보여', '이 보고서에서만 약어를 금지하면 뭐가 달라지는지 설명해줘'])('쓰기에서도 조언 요청은 문서 변경 권한이 없다 · %s', async (q) => {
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
  for (const key of ['본문', '의견', '진단', '약제', '문서', '원문']) expect(prompt).not.toContain('합성' + key + '표지');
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
  const incomplete = ['', 'YYYY-MM-DD', '2026-09', '2026년 9월', '2026-02-30']
    .map((startDate) => [{ ...curCase.adrRows[0], startDate }]);
  for (const adrRows of [[], [...curCase.adrRows, ...curCase.adrRows], ...incomplete]) {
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

test('AI가 필요한 필드와 빈칸만 한 번 요청하고 앱이 조회 결과를 돌려준다', async () => {
  const query = JSON.stringify({ adr_query: ['suspect', 'blanks'] });
  const h = setup('write', [query, '합성 답변']);
  const reply = await h.ask('원인으로 본 건 무슨 약이었지? 빠뜨린 것도 같이 짚어줄래?');
  expect(h.send).toHaveBeenCalledTimes(2);
  const [first, second] = h.send.mock.calls.map(([opts]) => opts.systemPrompt);
  expect(first).toContain('adr_query');
  expect(first).not.toContain('합성약제표지');
  expect(second).toContain('합성약제표지');
  expect(second).not.toContain('합성본문표지');
  expect(second).not.toContain('합성의견표지');
  expect(reply.text).toBe('합성 답변');
  expect(reply.meta).toContain('의심약');
  expect(reply.fieldJumps?.length).toBeGreaterThan(0);
  expect(h.updateCaseById).not.toHaveBeenCalled();
});

test('AI가 원문 용어의 코드 조회를 요청하면 로컬 표와 복사를 유지한다', async () => {
  const h = setup('ask', [JSON.stringify({ adr_query: ['meddra'], terms: ['Nausea', 'Headache'], output: 'show' })]);
  const reply = await h.ask('Nausea 하고 Headache 표준 분류 번호 좀 부탁할게');
  expect(reply.meddraTable?.rows.map((row) => row.original)).toEqual(['Nausea', 'Headache']);
  expect(h.send).toHaveBeenCalledOnce();
});

test.each([
  { adr_query: ['rawEmr'] },
  { adr_query: ['detail'], caseId: 'other' },
  { adr_query: ['meddra'], terms: ['추가로 지어낸 검색어'] },
  { adr_query: ['write'], detail: '악성 변경' },
  { adr_query: ['suspect', 'save_rule'] },
])('허용하지 않은 AI 요청은 전송하거나 실행하지 않는다 · %j', async (item) => {
  const h = setup('write', [JSON.stringify(item)]);
  const reply = await h.ask('아까 내용 좀 짚어줄래?');
  expect(reply.text).not.toContain('adr_query');
  expect(h.send).toHaveBeenCalledOnce();
  expect(h.search).not.toHaveBeenCalled();
  expect(h.updateCaseById).not.toHaveBeenCalled();
  expect(h.update).not.toHaveBeenCalled();
  expect(h.temporary).not.toHaveBeenCalled();
});

test('두 번째 응답의 재조회와 문서 갱신을 실행하지 않는다', async () => {
  const query = JSON.stringify({ adr_query: ['rules'] });
  const h = setup('write', [query, query]);
  const reply = await h.ask('앞으로 지키기로 해둔 게 있었나?');
  expect(h.send).toHaveBeenCalledTimes(2);
  expect(reply.text).not.toContain('adr_query');
  expect(h.updateCaseById).not.toHaveBeenCalled();
});

test.each([
  '앞으로 모든 보고서는 날짜를 YYYY-MM-DD 형식으로 정리해 줘',
  '앞으로 모든 보고서는 검사 수치를 표로 보여줘',
  '앞으로는 항상 존댓말로 설명해',
  '모든 보고서에서 약물명은 성분명을 확인해 줘',
])('지속적으로 지킬 지시는 공통 규칙으로 제안한다 · %s', (text) => {
  expect(parseChatRuleCommand(text)).toMatchObject({ scope: 'global', text });
});

test.each([
  '간질환 환자의 아세트아미노펜 최대 용량은?', '소아 환자에서 이부프로펜 써도 돼?',
  '일본 표준 용량은?', '이 표준 용어가 뭐야?', '발표의 핵심이 뭐야?', '일반적인 사례의 예시를 알려 줘',
])('일반 질문은 공백을 넘어 문서를 가리킬 수 없다 · %s', (text) => {
  expect(refersToReport(text)).toBe(false);
});

test.each(['이 약의 간독성 인과성은 보통 어떻게 평가해?', '이 문장은 보통 어떻게 고쳐?', '본문은 어떻게 수정해'])(
  '방법을 물어도 실행하지 않는다 · %s', (text) => expect(requestsDocumentAction(text)).toBe(false),
);

test.each(['본문 수정 부탁해요', '상세내용 작성 부탁드립니다', '본문 수정해 주세요. 날짜는 그대로 두고요.', '본문에 반영해 줘. 메드라 코드도 알려줘', '본문을 다듬어 줄래?'])(
  '문서 작업 지시를 뒤의 조회나 단서가 가리지 않는다 · %s', (text) => {
    expect(requestsDocumentAction(text)).toBe(true);
    expect(isMeddraLookupRequest(text)).toBe(false);
  },
);

test.each([
  ['피부 발진은?', '피부 발진'], ['간 효소 증가', '간 효소 증가'], ['간 효소 증가는?', '간 효소 증가'],
  ['급성 신손상도 찾아줘', '급성 신손상'], ['혈압 저하', '혈압 저하'],
])('한국어 복합 용어로 후속 조회한다 · %s', (text, term) => {
  const reply = resolveMeddraFollowUp(text, [{
    id: 'm', sender: 'ai', text: '', meta: '로컬 MedDRA 조회', meddraLookup: { outcome: 'matched', terms: ['오심'] },
  }], { sameCase: true });
  expect(reply).toEqual({ kind: 'lookup', terms: [term] });
});

test('조회 직후 짧은 질문이 사전에 없으면 AI가 필요한 날짜를 요청할 수 있다', async () => {
  const h = setup('ask', [JSON.stringify({ adr_query: ['dates'], output: 'show' }), '투여 이틀 뒤입니다.']);
  await h.ask('오심 메드라 코드 알려줘');
  const dates = await h.ask('그럼 처음 먹은 날은?');
  expect(dates.text).toContain('2026-09-15');
  expect(dates.text).toContain('2일');
  expect(dates.meddraTable).toBeUndefined();
  const next = await h.ask('한 줄로');
  expect(next.text).toBe('투여 이틀 뒤입니다.');
  expect(h.send).toHaveBeenCalledTimes(2);
  expect(h.updateCaseById).not.toHaveBeenCalled();
});

test('사전 자료로 해설을 생성해도 로컬 표와 조회 기록을 유지한다', async () => {
  const h = setup('ask', [
    JSON.stringify({ adr_query: ['meddra'], terms: ['Nausea'], output: 'answer' }), '합성 해설',
  ]);
  const reply = await h.ask('Nausea 표준 분류 번호와 뜻을 부탁할게');
  expect(reply.meddraTable?.rows[0].original).toBe('Nausea');
  expect(reply.meddraTable?.notes).toContain('합성 해설');
  expect(reply.meddraLookup?.outcome).toBe('matched');
});

test('조회한 규칙과 예문은 채팅 응답의 말투 지시와 분리한다', async () => {
  const h = setup('ask', [JSON.stringify({ adr_query: ['rules'] }), activeRule]);
  await h.ask('문장 쓸 때 늘 지키기로 한 게 뭐였지? 예시도 하나만.');
  const prompt = h.send.mock.calls[1][0].systemPrompt;
  expect(prompt).toContain(activeRule);
  expect(prompt).not.toContain('동료 약사');
});

test('같은 대화 중 표의 발현일을 바꾸고 지우면 조회 때마다 현재 값으로 간격을 판단한다', async () => {
  const query = JSON.stringify({ adr_query: ['dates'], output: 'show' });
  const h = setup('ask', [query, query, query]);
  expect((await h.ask('그럼 얼마 뒤에 증상이 나타났지?')).text).toContain('2일입니다');
  h.curCase.adrRows[0].startDate = '2026-09-23';
  expect((await h.ask('지금 기록으론 얼마나 걸렸어?')).text).toContain('8일입니다');
  h.curCase.adrRows[0].startDate = '';
  const missing = await h.ask('다시 계산해 줄래?');
  expect(missing.text).toContain('각각 하루로 특정');
  expect(missing.text).not.toContain('일입니다');
  expect(missing.text).not.toContain('NaN');
  expect(h.updateCaseById).not.toHaveBeenCalled();
});

test('공통 규칙 뒤의 작업을 모두 원래 순서대로 보존한다', () => {
  const command = parseChatRuleCommand('앞으로 공통 규칙은 간결하고 정확하게 쓰고 본문을 수정하고 빈칸을 알려줘');
  expect(command?.remainingRequest).toBe('본문을 수정하고 빈칸을 알려줘');
  expect(command?.text).toBe('앞으로 공통 규칙은 간결하고 정확하게');
});

test('환자군 일반 질문과 현재 환자 참조를 구분한다', () => {
  expect(refersToReport('이 환자군에서 흔한 이상반응은?')).toBe(false);
  expect(refersToReport('이 환자의 이상반응은?')).toBe(true);
});

test('일반 답변으로 화제가 바뀐 뒤 조사형 질문은 이전 MedDRA 조회를 이어받지 않는다', () => {
  const lookup = { id: 'm', sender: 'ai' as const, text: '', meta: '로컬 MedDRA 조회',
    meddraLookup: { outcome: 'matched' as const, terms: ['오심'] } };
  const answer = { id: 'a', sender: 'ai' as const, text: '약물 부작용 설명', meta: '' };
  expect(resolveMeddraFollowUp('구토는?', [lookup], { sameCase: true })).toEqual({ kind: 'lookup', terms: ['구토'] });
  expect(resolveMeddraFollowUp('구토는?', [lookup, answer], { sameCase: true })).toBeNull();
});
