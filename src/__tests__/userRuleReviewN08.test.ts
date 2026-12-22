import { describe, expect, test, vi } from 'vitest';
import { createBlankCase, DEFAULT_REPORT_CONFIG } from '../data/seedCases';
import type { AdrCase, LlmConfig } from '../types/adr';
import { parseAdrUpdateResponse } from '../domain/adrUpdate';
import { callReviewAi } from '../workspace/ai/reviewAiCall';
import { applyParsedReview, prepareReviewedCase } from '../workspace/reviewResult';

const llmConfig: LlmConfig = {
  provider: 'openAiApi', model: 'fixed', ollamaLocalUrl: '', ollamaCloudUrl: '', customBaseUrl: '',
  maskPhiForCloud: true, confirmPhiBeforeSend: false, enabledProviders: [], visibleModels: {}, reasoningEffort: 'auto',
};

type TableCombo = { existingDrug: boolean; existingAdr: boolean; responseTable: boolean };

const TABLE_COMBOS: Array<[string, TableCombo]> = [
  ['existing+response', { existingDrug: true, existingAdr: true, responseTable: true }],
  ['existing-only', { existingDrug: true, existingAdr: true, responseTable: false }],
  ['response-only', { existingDrug: false, existingAdr: false, responseTable: true }],
  ['none', { existingDrug: false, existingAdr: false, responseTable: false }],
];

function caseWith(rawEmr: string, combo: TableCombo, drug = '합성약 A'): AdrCase {
  return {
    ...createBlankCase(),
    id: `case_n08_${Math.random().toString(36).slice(2, 8)}`,
    isBlank: false,
    dateSort: '2026-12-21',
    rawEmr,
    detail: rawEmr,
    suspectRows: combo.existingDrug ? [{
      drug, kpicQuery: drug, dose: '1', doseNote: '', freq: '1', interval: '1',
      startDate: '', endDate: '', indication: '합성 적응증', meddraCode: '',
      action: '투여중지', rechallenge: '모름', lot: '',
    }] : [],
    adrRows: combo.existingAdr
      ? [{ term: '발진', meddra: '', startDate: '', endDate: '', timeNote: '', outcome: '회복됨', sae: '비중대', action: '' }]
      : [],
  };
}

async function runPath(working: AdrCase, replyData: Record<string, unknown>) {
  const reply = '```adr-update\n' + JSON.stringify(replyData) + '\n```';
  const parsed = parseAdrUpdateResponse(reply);
  expect(parsed.ok).toBe(true);
  if (!parsed.ok) throw new Error('parse');
  const mock = vi.fn(async () => ({
    live: { ok: true as const, data: { reply, providerUsed: 'synthetic', modelUsed: 'fixed', phiMasked: true } },
    parsed,
  }));
  const result = await callReviewAi({
    working,
    userPrompt: '리뷰해 주세요.',
    reportConfig: DEFAULT_REPORT_CONFIG,
    caseRules: [],
    policy: 'clinical',
    userRefs: [],
    pathBCases: [],
    evidence: [],
    confirmedAnswers: [],
    llmConfig,
    providerStatuses: [],
    signal: new AbortController().signal,
    reportProgress: () => undefined,
    onAttempt: () => undefined,
    callAiWithAdrJsonRetry: mock as never,
  });
  expect(result.parsed?.ok).toBe(true);
  if (!result.parsed?.ok) throw new Error('verification');
  const applied = applyParsedReview({
    working,
    parsed: result.parsed,
    sourceDetail: working.detail,
    sourceRawEmr: working.rawEmr,
    reportProgress: () => undefined,
  });
  const prepared = prepareReviewedCase(applied.working, applied.confirmProposals, '2026-12-21T00:00:00.000Z');
  return { applied, prepared, response: replyData };
}

describe('N08 — 투약 빈도·날짜별 총량과 보류 후보 보존 (B 단독 결합 경로)', () => {
  test.each(TABLE_COMBOS)('증상 횟수를 투약 빈도로 계산한 총량은 표 조합과 무관하게 자동 반영하지 않고 후보를 보존한다: %s', async (_label, combo) => {
    for (const raw of [
      '합성약 A 50mg 투여. 구토 1일 2회.',
      '합성약 A 50mg 투여 후 구토가 1일 2회 발생했다.',
      '합성약 A 50mg 투여 후, 구토가 1일 2회 발생했다.',
      '합성약 A 50mg 투여 후 두통이 하루 2회 발생했다.',
      '합성약 A 50mg 투여. 구토가 하루 2회.',
    ]) {
      const opinion = '합성약 A 1일 총용량 100mg으로 요약한다.';
      const reply: Record<string, unknown> = { opinion };
      if (combo.responseTable) {
        reply.suspectRows = [{ drug: '합성약 A' }];
        reply.adrRows = [{ term: '발진' }];
      }
      const { applied, prepared } = await runPath(caseWith(raw, combo), reply);
      expect(applied.working.opinion).not.toContain('100mg');
      expect(applied.confirmProposals.length).toBe(1);
      expect(applied.confirmProposals[0].payload.opinion).toBe(opinion);
      expect(applied.confirmProposals[0].warning).toMatch(/원문 근거가 없는 수치|원문과 다른 수치·날짜/);
      expect(prepared.pendingProposals?.some((proposal) => proposal.payload.opinion === opinion)).toBe(true);
    }
  });

  test.each(TABLE_COMBOS)('같은 투약 지시의 1일 총량은 표 조합과 무관하게 유지하고 1회량 오용은 막는다: %s', async (_label, combo) => {
    for (const raw of [
      '합성약 A 50mg 1일 2회 투여 후 구토.',
      '합성약 A 50mg을 1일 2회 복용 후 발진.',
      '합성약 A 1일 2회 50mg 투여 후 발진.',
      '합성약 A 50mg 하루 2회 복용 후 발진.',
    ]) {
      const reply: Record<string, unknown> = { opinion: '합성약 A 1일 총용량 100mg으로 요약한다.' };
      if (combo.responseTable) {
        reply.suspectRows = [{ drug: '합성약 A' }];
        reply.adrRows = [{ term: '발진' }];
      }
      const good = await runPath(caseWith(raw, combo), reply);
      expect(good.applied.working.opinion).toContain('100mg');
      expect(good.applied.confirmProposals).toEqual([]);

      const single = await runPath(caseWith(raw, combo), {
        ...(combo.responseTable ? { suspectRows: [{ drug: '합성약 A' }] } : {}),
        opinion: '합성약 A 1회 100mg 투여.',
      });
      expect(single.applied.working.opinion).not.toContain('100mg');
      expect(single.applied.confirmProposals.length).toBe(1);
    }
  });

  test.each(TABLE_COMBOS)('어제와 오늘의 용량·총량을 날짜별로 분리해 오늘 100mg 오반영을 막고 정상 총량은 유지한다: %s', async (_label, combo) => {
    const twoDay = '어제 합성약 A 50mg 하루 2회 투여. 오늘 합성약 A 25mg 하루 1회 투여.';
    const replyFor = (opinion: string): Record<string, unknown> => {
      const reply: Record<string, unknown> = { opinion };
      if (combo.responseTable) {
        reply.suspectRows = [{ drug: '합성약 A' }];
        reply.adrRows = [{ term: '발진' }];
      }
      return reply;
    };
    const working = () => caseWith(twoDay, combo);

    const wrong = await runPath(working(), replyFor('오늘 합성약 A 1일 총용량 100mg이다.'));
    expect(wrong.applied.working.opinion).not.toContain('100mg');
    expect(wrong.applied.confirmProposals.length).toBe(1);
    expect(wrong.prepared.pendingProposals?.some((proposal) => String(proposal.payload.opinion).includes('100mg'))).toBe(true);

    const todayOk = await runPath(working(), replyFor('오늘 합성약 A 1일 총용량 25mg이다.'));
    expect(todayOk.applied.working.opinion).toContain('25mg');
    expect(todayOk.applied.confirmProposals).toEqual([]);

    const yesterdayOk = await runPath(working(), replyFor('어제 합성약 A 1일 총용량 100mg이다.'));
    expect(yesterdayOk.applied.working.opinion).toContain('100mg');
    expect(yesterdayOk.applied.confirmProposals).toEqual([]);

    const todayWrongDose = await runPath(working(), replyFor('오늘 합성약 A 50mg 투여.'));
    expect(todayWrongDose.applied.working.opinion).not.toContain('50mg');
    expect(todayWrongDose.applied.confirmProposals.length).toBe(1);

    const once = '어제 합성약 A 50mg 하루 2회 투여. 오늘 합성약 A 50mg 하루 1회 투여.';
    const onceWorking = () => caseWith(once, combo);
    const wrongTotal = await runPath(onceWorking(), replyFor('오늘 합성약 A 1일 총용량 100mg이다.'));
    expect(wrongTotal.applied.working.opinion).not.toContain('100mg');
    expect(wrongTotal.applied.confirmProposals.length).toBe(1);
    const todayFifty = await runPath(onceWorking(), replyFor('오늘 합성약 A 1일 총용량 50mg이다.'));
    expect(todayFifty.applied.working.opinion).toContain('50mg');
    const ydayTotal = await runPath(onceWorking(), replyFor('어제 합성약 A 1일 총용량 100mg이다.'));
    expect(ydayTotal.applied.working.opinion).toContain('100mg');
    const singleHundred = await runPath(onceWorking(), replyFor('오늘 합성약 A 1회 100mg 투여.'));
    expect(singleHundred.applied.working.opinion).not.toContain('100mg');
    expect(singleHundred.applied.confirmProposals.length).toBe(1);
  });

  test.each(TABLE_COMBOS)('원문에 이미 적힌 과거 총량은 날짜 문맥과 함께 유지하고 오늘 총량으로 옮겨 쓰지 않는다: %s', async (_label, combo) => {
    const raw = '어제 합성약 A 총용량 100mg 투여. 오늘 합성약 A 25mg 1일 1회 투여.';
    const replyFor = (opinion: string): Record<string, unknown> => {
      const reply: Record<string, unknown> = { opinion };
      if (combo.responseTable) {
        reply.suspectRows = [{ drug: '합성약 A' }];
        reply.adrRows = [{ term: '발진' }];
      }
      return reply;
    };
    const wrong = await runPath(caseWith(raw, combo), replyFor('오늘 합성약 A 1일 총용량 100mg이다.'));
    expect(wrong.applied.working.opinion).not.toContain('100mg');
    expect(wrong.applied.confirmProposals.length).toBe(1);
    const yday = await runPath(caseWith(raw, combo), replyFor('어제 합성약 A 1일 총용량 100mg이다.'));
    expect(yday.applied.working.opinion).toContain('100mg');
    const today = await runPath(caseWith(raw, combo), replyFor('오늘 합성약 A 1일 총용량 25mg이다.'));
    expect(today.applied.working.opinion).toContain('25mg');
  });

  test.each(TABLE_COMBOS)('조사 유무와 표 조합에 관계없이 근거 있는 정상 단일 총량을 유지한다: %s', async (_label, combo) => {
    for (const raw of [
      '오늘 합성약 A를 25mg 1일 1회 투여.',
      '오늘 합성약 A 25mg 1일 1회 투여.',
      '오늘 합성약 A를 25mg 하루 1회 투여.',
    ]) {
      const reply: Record<string, unknown> = { opinion: '오늘 합성약 A 총 25mg이다.' };
      if (combo.responseTable) {
        reply.suspectRows = [{ drug: '합성약 A' }];
        reply.adrRows = [{ term: '발진' }];
      }
      const { applied } = await runPath(caseWith(raw, combo), reply);
      expect(applied.working.opinion).toContain('25mg');
      expect(applied.confirmProposals).toEqual([]);
    }
  });

  test('다른 약의 빈도와 다른 증상의 빈도를 차용하지 않는다', async () => {
    const combo = TABLE_COMBOS[0][1];
    const replyFor = (opinion: string) => ({ opinion, suspectRows: [{ drug: '합성약 A' }], adrRows: [{ term: '발진' }] });
    const otherDrug = await runPath(
      caseWith('합성약 A 50mg 1일 1회, 합성약 B 10mg 하루 2회 복용 후 발진.', combo),
      replyFor('합성약 A 1일 총용량 100mg이다.'),
    );
    expect(otherDrug.applied.working.opinion).not.toContain('100mg');
    expect(otherDrug.applied.confirmProposals.length).toBe(1);
    const otherSymptom = await runPath(
      caseWith('합성약 A 50mg 투여 후 발진. 구토가 하루 2회 발생.', combo),
      replyFor('합성약 A 1일 총용량 100mg이다.'),
    );
    expect(otherSymptom.applied.working.opinion).not.toContain('100mg');
    expect(otherSymptom.applied.confirmProposals.length).toBe(1);
  });
  test('명시 날짜 회차도 분리해 날짜를 바꿔 쓴 총량을 보류하고 정상 총량은 유지한다', async () => {
    const combo = TABLE_COMBOS[0][1];
    const raw = '2026-12-20 합성약 A 50mg 하루 2회 투여. 2026-12-21 합성약 A 25mg 하루 1회 투여.';
    const replyFor = (opinion: string) => ({ opinion, suspectRows: [{ drug: '합성약 A' }], adrRows: [{ term: '발진' }] });
    const wrong = await runPath(caseWith(raw, combo), replyFor('2026-12-21 합성약 A 1일 총용량 100mg이다.'));
    expect(wrong.applied.working.opinion).not.toContain('100mg');
    expect(wrong.applied.confirmProposals.length).toBe(1);
    const today = await runPath(caseWith(raw, combo), replyFor('2026-12-21 합성약 A 1일 총용량 25mg이다.'));
    expect(today.applied.working.opinion).toContain('25mg');
    const yesterday = await runPath(caseWith(raw, combo), replyFor('2026-12-20 합성약 A 1일 총용량 100mg이다.'));
    expect(yesterday.applied.working.opinion).toContain('100mg');
  });

  test('다른 약명·어순 변형에서도 증상 하루 2회를 투약 빈도로 쓰지 않고 정상 투약 빈도만 인정한다', async () => {
    const combo = TABLE_COMBOS[0][1];
    const replyFor = (opinion: string) => ({ opinion, suspectRows: [{ drug: '가상약 B' }], adrRows: [{ term: '두통' }] });
    const bad = await runPath(caseWith('가상약 B 20mg 투여 후 두통이 하루 2회 발생했다.', combo, '가상약 B'), replyFor('가상약 B 1일 총용량 40mg이다.'));
    expect(bad.applied.working.opinion).not.toContain('40mg');
    expect(bad.applied.confirmProposals.length).toBe(1);
    const good = await runPath(caseWith('가상약 B 하루 2회 20mg 복용 후 두통.', combo, '가상약 B'), replyFor('가상약 B 1일 총용량 40mg이다.'));
    expect(good.applied.working.opinion).toContain('40mg');
    expect(good.applied.confirmProposals).toEqual([]);
  });
  test('뒷단 사실 가드만 잡는 근거 없는 체중 수치도 후보를 사유와 함께 보존한다', async () => {
    const combo = TABLE_COMBOS[0][1];
    const raw = '합성약 A 50mg 1일 2회 투여 후 발진.';
    const opinion = '환자 체중 70kg 확인.';
    const { applied, prepared } = await runPath(
      caseWith(raw, combo),
      { opinion, suspectRows: [{ drug: '합성약 A' }], adrRows: [{ term: '발진' }] },
    );
    expect(applied.working.opinion).not.toContain('70kg');
    expect(applied.confirmProposals.length).toBe(1);
    expect(applied.confirmProposals[0].payload.opinion).toBe(opinion);
    expect(applied.confirmProposals[0].warning).toMatch(/근거가 없는 수치/);
    expect(prepared.pendingProposals?.some((proposal) => proposal.payload.opinion === opinion)).toBe(true);
  });

  test.each([
    ['12/20 합성약 A 50mg 1일 2회 투여. 12/21 합성약 A 25mg 1일 1회 투여.', '12/21'],
    ['12월 20일 합성약 A 50mg 1일 2회 투여. 12월 21일 합성약 A 25mg 1일 1회 투여.', '12월 21일'],
    ['2026년 12월 20일 합성약 A 50mg 1일 2회 투여. 2026년 12월 21일 합성약 A 25mg 1일 1회 투여.', '12/21'],
  ])('연도 없는 날짜·한글 날짜에서도 다른 날의 총량을 자동 반영하지 않는다: %s', async (raw, day) => {
    const combo = TABLE_COMBOS[0][1];
    const replyFor = (opinion: string) => ({ opinion, suspectRows: [{ drug: '합성약 A' }], adrRows: [{ term: '발진' }] });
    const wrong = await runPath(caseWith(raw, combo), replyFor(`${day} 합성약 A 1일 총용량 100mg이다.`));
    expect(wrong.applied.working.opinion).not.toContain('100mg');
    expect(wrong.applied.confirmProposals.length).toBe(1);
    const right = await runPath(caseWith(raw, combo), replyFor(`${day} 합성약 A 1일 총용량 25mg이다.`));
    expect(right.applied.working.opinion).toContain('25mg');
    expect(right.applied.confirmProposals).toEqual([]);
  });

  test('경로·쉼표가 낀 투약 빈도는 유지하고 빈도 뒤에 증상이 오면 보류한다', async () => {
    const combo = TABLE_COMBOS[0][1];
    const reply = { opinion: '합성약 A 1일 총용량 100mg이다.', suspectRows: [{ drug: '합성약 A' }], adrRows: [{ term: '발진' }] };
    for (const raw of ['합성약 A 50mg PO BID 투여.', '합성약 A 50mg, 1일 2회 투여.']) {
      const good = await runPath(caseWith(raw, combo), reply);
      expect(good.applied.working.opinion, raw).toContain('100mg');
    }
    const symptom = await runPath(caseWith('합성약 A 50mg 1일 2회 구토 발생.', combo), reply);
    expect(symptom.applied.working.opinion).not.toContain('100mg');
    expect(symptom.applied.confirmProposals.length).toBe(1);
  });
});
