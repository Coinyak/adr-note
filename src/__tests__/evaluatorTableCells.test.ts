import { describe, expect, test } from 'vitest';
import { runReview } from '../../evals/seriousness/harness';
import { createBlankCase, DEFAULT_REPORT_CONFIG } from '../data/seedCases';
import type { AdrCase, AdrRow, ConcomRow, StructuredProposal, SuspectRow } from '../types/adr';
import { callReviewAi, type ReviewAiCallOptions } from '../workspace/ai/reviewAiCall';
import { applyAllStructuredProposalsGuarded } from '../workspace/proposalNumericGuard';
import { buildAiProofreading } from '../workspace/proofreading';
import { parseAdrUpdateResponse } from '../domain/adrUpdate';

/** AI가 빈칸이나 '알 수 없음'으로 돌려준 칸에서 평가자가 적은 값이 사라지지 않는지 앱의 리뷰 경로로 확인한다. */
const SUSPECT: SuspectRow = { drug: '합성약 A', kpicQuery: '합성약', dose: '2', doseNote: '20mg', freq: '3', interval: '7', startDate: '2026-12-01', endDate: '2026-12-04', indication: '폐렴', meddraCode: '10035664', action: '투여중지', rechallenge: '재투여하지 않음', lot: 'L123' };
const CONCOM: ConcomRow = { drug: '합성약 B', kpicQuery: '합성약', dose: '1', doseNote: '5mg', freq: '2', interval: '3', startDate: '2026-11-01', endDate: '2026-12-03', indication: '고혈압', meddraCode: '10020772', action: '용량변경없음', note: '감별 대상' };
const ADR: AdrRow = { term: '발진', meddra: '10037844', startDate: '2026-12-03', endDate: '2026-12-06', timeNote: '투여 2일 후', outcome: '회복됨', sae: '중대 (입원/연장)', action: '항히스타민제 투여' };
const TABLES = { suspectRows: [SUSPECT], concomRows: [CONCOM], adrRows: [ADR] };
type Tables = { suspectRows?: object[]; concomRows?: object[]; adrRows?: object[] };

const OPINION = '합성약 A 투여 후 발진이 발생하였다.';
const SOURCE = '합성약 A와 합성약 B 투여 후 발진.';
const LONG = `${Array.from({ length: 120 }, (_, index) => `2024-0${(index % 9) + 1}-10 경과기록 작성과: 가정의학과\nS) 특별한 불편 없음. 식사와 수면 양호함.\nP) 저염식과 운동 지속하도록 설명함. 다음 정기 방문 안내함.`).join('\n\n')}\n\n`;

/** 이름만 남기고 나머지 칸을 모두 value로 돌려주는 AI. */
const blanked = <T extends object>(row: T, value: string, over: Partial<T> = {}): T => ({
  ...Object.fromEntries(Object.entries(row).map(([key, old]) => [key, key === 'drug' || key === 'term' ? old : value])), ...over,
}) as T;
const caseOf = (source: string, tables: Tables = TABLES): AdrCase => ({ ...createBlankCase(), id: `cells_${Math.random()}`, isBlank: false, dateSort: '2026-12-20', detail: source, rawEmr: source, ...tables }) as AdrCase;
const replyOf = (answer: object) => `\`\`\`adr-update\n${JSON.stringify(answer)}\n\`\`\``;

async function review(working: AdrCase, answer: Tables) {
  const prompts: string[] = [];
  const result = await runReview(working, async (request) => {
    prompts.push(`${request.systemPrompt}\n${request.userPrompt}`);
    return replyOf({ opinion: OPINION, ...answer });
  });
  if (!result) throw new Error('답변을 읽지 못했습니다.');
  return { ...result, prompts };
}

describe.each([['짧은 원문', ''], ['긴 원문', LONG]])('%s', (_label, prefix) => {
  test.each(['', '알 수 없음', '미상'])('AI가 모든 칸을 "%s"로 돌려줘도 세 표의 값이 그대로 남는다', async (value) => {
    const { final, held } = await review(caseOf(prefix + SOURCE), {
      suspectRows: [blanked(SUSPECT, value)], concomRows: [blanked(CONCOM, value)], adrRows: [blanked(ADR, value)],
    });
    expect(final.suspectRows).toMatchObject([SUSPECT]);
    expect(final.concomRows).toMatchObject([CONCOM]);
    expect(final.adrRows).toMatchObject([ADR]);
    expect(held).toEqual([]);
  });

  test('AI가 칸을 아예 빼고 답해도 남는다', async () => {
    const { final } = await review(caseOf(prefix + SOURCE), { suspectRows: [{ drug: '합성약 A' }], concomRows: [{ drug: '합성약 B' }], adrRows: [{ term: '발진' }] });
    expect(final).toMatchObject(TABLES);
  });

  test('AI가 다른 값을 낸 칸은 지금처럼 AI의 값으로 바뀐다', async () => {
    const { final } = await review(caseOf(prefix + SOURCE), {
      suspectRows: [blanked(SUSPECT, '', { freq: '2', action: '용량변경없음' })], concomRows: [CONCOM], adrRows: [blanked(ADR, '', { outcome: '회복중', sae: '비중대' })],
    });
    expect(final.suspectRows).toMatchObject([{ ...SUSPECT, freq: '2', action: '용량변경없음' }]);
    expect(final.adrRows).toMatchObject([{ ...ADR, outcome: '회복중', sae: '비중대' }]);
  });

  test('평가자가 비워 둔 칸과 AI가 뺀 행은 되살리지 않는다', async () => {
    const empty = blanked(SUSPECT, '', { action: '', rechallenge: '' });
    const working = caseOf(prefix + SOURCE, { suspectRows: [empty, { ...SUSPECT, drug: '합성약 C' }], concomRows: [CONCOM], adrRows: [ADR] });
    const { final } = await review(working, { suspectRows: [blanked(SUSPECT, '알 수 없음')], concomRows: [CONCOM], adrRows: [ADR] });
    expect(final.suspectRows).toHaveLength(1);
    expect(final.suspectRows[0]).toMatchObject({ drug: '합성약 A', dose: '', freq: '', interval: '', startDate: '', endDate: '', indication: '' });
  });

  test('AI가 약을 의심약과 병용약 사이에서 옮겨도 남는다', async () => {
    const { final } = await review(caseOf(prefix + SOURCE), { suspectRows: [{ drug: '합성약 B' }], concomRows: [{ drug: '합성약 A' }], adrRows: [ADR] });
    const { note: _note, ...moved } = CONCOM;
    const { rechallenge: _rechallenge, lot: _lot, ...demoted } = SUSPECT;
    expect(final.suspectRows).toMatchObject([moved]);
    expect(final.concomRows).toMatchObject([demoted]);
    expect(final.concomRows[0]).not.toHaveProperty('lot');
  });

  test('외래 기록에 마지막 복용일이 없어도 평가자가 적은 종료일은 남는다', async () => {
    const visit = (date: string, drug: string) => `외래경과 작성과: 피부과 (${date})\n정규 오더 >\n  (1) ${drug} 20mg tab\n\n`;
    const source = `${prefix}${visit('2026-12-01', '합성약 A')}${visit('2026-12-05', '합성약 D')}${SOURCE}`;
    for (const endDate of ['', SUSPECT.endDate]) {
      const { final, violations } = await review(caseOf(source), { ...TABLES, suspectRows: [{ ...SUSPECT, endDate }] });
      expect(final.suspectRows[0].endDate).toBe(SUSPECT.endDate);
      expect(violations.filter((item) => item.code === 'V2')).toEqual([]);
    }
    const guessed = await review(caseOf(source), { ...TABLES, suspectRows: [{ ...SUSPECT, endDate: '2026-12-05' }] });
    expect(guessed.final.suspectRows[0].endDate).toBe(SUSPECT.endDate);
    expect(guessed.violations.map((item) => item.message).join()).toContain("처방이 바뀐 날(2026-12-05)을 '합성약 A'의 종료일로");
  });

  test('AI가 비운 칸도 보고서에 남을 값으로 검증한다', async () => {
    const answer = { opinion: '합성약 A 중단 후 발진이 회복되어 Probable로 평가하였다.', causality: { who: 'Probable (상당히 확실함)' } };
    const echoed = await review(caseOf(prefix + SOURCE), { ...TABLES, ...answer });
    const emptied = await review(caseOf(prefix + SOURCE), { suspectRows: [{ drug: '합성약 A' }], concomRows: [{ drug: '합성약 B' }], adrRows: [{ term: '발진' }], ...answer });
    expect(emptied.violations).toEqual(echoed.violations);
    expect(emptied.prompts).toHaveLength(echoed.prompts.length);
  });
});

test('보고된 사례: 용량·횟수·간격을 빈칸이나 알 수 없음으로 답해도 1/1/1이 남는다', async () => {
  const row = { ...blanked(SUSPECT, ''), dose: '1', freq: '1', interval: '1' };
  const working = caseOf('2026-12-01 합성약 A 10mg 1일 1회 투여 후 발진 발생.', { suspectRows: [row] });
  for (const value of ['', '알 수 없음']) {
    const { final } = await review(working, { suspectRows: [{ drug: '합성약 A', dose: value, freq: value, interval: value }], adrRows: [{ term: '발진' }] });
    expect(final.suspectRows[0]).toMatchObject({ dose: '1', freq: '1', interval: '1' });
  }
});

test('긴 원문의 검토의견을 쓸 때 AI에게 평가자가 적은 값이 든 표를 준다', async () => {
  const { prompts } = await review(caseOf(LONG + SOURCE), { suspectRows: [{ drug: '합성약 A' }], concomRows: [{ drug: '합성약 B' }], adrRows: [{ term: '발진' }] });
  const table = prompts.find((prompt) => prompt.includes('[검증된 표]'))?.split('[검증된 표]')[1].split('\n\n')[0] ?? '';
  for (const value of [SUSPECT.startDate, SUSPECT.doseNote, CONCOM.note, ADR.sae]) expect(table).toContain(value);
});

test('긴 원문의 전송 승인 화면에 AI에게 보낼 표를 보여 주고, 표에만 적힌 이름도 가린다', async () => {
  const note = '보호자: 김합성 통화로 확인';
  const working = caseOf(LONG + SOURCE, { ...TABLES, concomRows: [{ ...CONCOM, note }] });
  const answer = { suspectRows: [{ drug: '합성약 A' }], concomRows: [{ drug: '합성약 B' }], adrRows: [{ term: '발진' }] };
  const approvals: Array<{ systemPrompt: string; patientNames: string[] }> = [];
  const sent: string[] = [];
  await callReviewAi({
    working, userPrompt: '리뷰해 주세요.', reportConfig: DEFAULT_REPORT_CONFIG, caseRules: [], policy: 'clinical', skipLiterature: true,
    userRefs: [], pathBCases: [], evidence: [], confirmedAnswers: [], providerStatuses: [], llmConfig: { provider: 'openAiApi', model: 'fixed', reasoningEffort: 'auto' },
    signal: new AbortController().signal, reportProgress: () => undefined, onAttempt: () => undefined,
    prepareChatSession: async (request: (typeof approvals)[number]) => {
      approvals.push(request);
      return { send: async (stage: { userPrompt: string }) => {
        sent.push(stage.userPrompt);
        return { ok: true, data: { reply: replyOf({ opinion: OPINION, ...answer }), providerUsed: 'synthetic', modelUsed: 'fixed', phiMasked: true } };
      } };
    },
  } as unknown as ReviewAiCallOptions);
  expect(sent.some((prompt) => prompt.includes(note))).toBe(true);
  expect(approvals).toHaveLength(1);
  for (const cell of [note, ...Object.values(SUSPECT), ...Object.values(ADR)]) expect(approvals[0].systemPrompt).toContain(cell);
  expect(approvals[0].patientNames).toContain('김합성');
});

describe('같은 약이 여러 행일 때', () => {
  const first = { ...SUSPECT, doseNote: '50mg', freq: '1', startDate: '2026-12-01', endDate: '2026-12-02' };
  const second = { ...SUSPECT, doseNote: '25mg', freq: '2', startDate: '2026-12-05', endDate: '2026-12-06' };
  const working = () => caseOf(SOURCE, { ...TABLES, suspectRows: [first, second] });

  test('AI가 순서를 바꿔도 각 회차의 값이 제 행에 남는다', async () => {
    const suspectRows = [second, first].map(({ drug, doseNote, startDate }) => ({ drug, doseNote, startDate }));
    const { final } = await review(working(), { ...TABLES, suspectRows });
    expect(final.suspectRows).toMatchObject([second, first]);
  });

  test('AI가 두 회차를 한 행으로 줄여 어느 값인지 갈리면 고르지 않고, 같은 값만 남긴다', async () => {
    const { final } = await review(working(), { ...TABLES, suspectRows: [{ drug: '합성약 A' }] });
    expect(final.suspectRows).toHaveLength(1);
    expect(final.suspectRows[0]).toMatchObject({ freq: '', startDate: '', endDate: '', interval: '7', indication: '폐렴' });
  });

  test('AI가 새로 더한 회차에는 기존 행의 값을 옮겨 적지 않는다', async () => {
    const { final } = await review(caseOf(SOURCE), { ...TABLES, suspectRows: [SUSPECT, { drug: '합성약 A', startDate: '2026-12-10' }] });
    expect(final.suspectRows[1]).toMatchObject({ startDate: '2026-12-10', endDate: '', doseNote: '', freq: '', indication: '' });
  });
});

test('기록에 없어 받지 않은 AI의 투여 조치 대신 평가자가 적은 조치를 남긴다', async () => {
  const written = { ...SUSPECT, action: '용량변경없음' };
  const { final } = await review(caseOf(SOURCE, { ...TABLES, suspectRows: [written] }), { ...TABLES, suspectRows: [{ ...SUSPECT, action: '용량증가' }] });
  expect(final.suspectRows[0].action).toBe('용량변경없음');
});

test('투여 목적이 바뀌면 이전 목적의 MedDRA 코드를 남기지 않는다', async () => {
  const { final } = await review(caseOf(SOURCE), { ...TABLES, suspectRows: [{ ...SUSPECT, indication: '기관지염', meddraCode: '' }] });
  expect(final.suspectRows[0]).toMatchObject({ indication: '기관지염', meddraCode: '' });
});

describe('첨삭의 표 제안을 나중에 적용할 때', () => {
  const pendingFor = (snapshot: AdrCase, answer: Tables): StructuredProposal[] => {
    const parsed = parseAdrUpdateResponse(replyOf(answer));
    if (!parsed.ok) throw new Error('답변을 읽지 못했습니다.');
    return buildAiProofreading(snapshot.detail, snapshot, [], parsed).proposals;
  };

  test('적용하는 시점의 표를 기준으로 남기고, 그사이 평가자가 비운 칸은 되살리지 않는다', () => {
    const snapshot = caseOf(SOURCE);
    const pendingProposals = pendingFor(snapshot, { suspectRows: [{ drug: '합성약 A' }], concomRows: [{ drug: '합성약 B' }], adrRows: [{ term: '발진' }] });
    const edited = { ...SUSPECT, freq: '4', lot: '' };
    const next = applyAllStructuredProposalsGuarded({ ...snapshot, suspectRows: [edited], pendingProposals });
    expect(next).toMatchObject({ ...TABLES, suspectRows: [edited] });
    expect(next.pendingProposals?.every((item) => item.applied && !item.warning)).toBe(true);
  });

  test('표를 차례로 모두 적용할 때 다른 표로 옮긴 약의 값도 남는다', () => {
    const snapshot = caseOf(SOURCE);
    const pendingProposals = pendingFor(snapshot, { suspectRows: [{ drug: '합성약 B' }], concomRows: [{ drug: '합성약 A' }] });
    const next = applyAllStructuredProposalsGuarded({ ...snapshot, pendingProposals });
    expect(next.suspectRows).toMatchObject([{ startDate: CONCOM.startDate, doseNote: CONCOM.doseNote }]);
    expect(next.concomRows).toMatchObject([{ startDate: SUSPECT.startDate, doseNote: SUSPECT.doseNote }]);
  });
});
