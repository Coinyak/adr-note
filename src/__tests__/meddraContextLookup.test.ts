import { describe, expect, test, vi } from 'vitest';
import { createBlankCase } from '../data/seedCases';
import type { AdrCase } from '../types/adr';
import type { MeddraSearchHit } from '../services/tauri/meddra';
import type { MeddraInterpretationResponse } from '../types/meddra';
import { classifyMeddraChatInput } from '../domain/meddraRequest';
import { buildMeddraListCopy, buildMeddraTableCopy } from '../domain/meddraTable';
import { resolveLocalMeddraChat } from '../workspace/meddraLookup';
import { resolveContextualMeddraChat } from '../workspace/meddraContextLookup';

const DB: MeddraSearchHit[] = [
  { code: '10038262', term: 'Reflux esophagitis', ptCode: '10038262', currency: 'Y', lang: 'en' },
  { code: '10038262', term: '역류성 식도염', ptCode: '10038262', currency: 'Y', lang: 'ko' },
  { code: '10038263', term: 'Reflux oesophagitis', ptCode: '10038263', currency: 'Y', lang: 'en' },
  { code: '10038263', term: '역류성 식도염', ptCode: '10038263', currency: 'Y', lang: 'ko' },
  { code: '10008882', term: 'Chronic superficial gastritis', ptCode: '10008882', currency: 'Y', lang: 'en' },
  { code: '10008882', term: '만성 표재성 위염', ptCode: '10008882', currency: 'Y', lang: 'ko' },
  { code: '10028813', term: '구역', ptCode: '10028813', currency: 'Y', lang: 'ko' },
  { code: '10033795', term: '오심', ptCode: '10033795', currency: 'Y', lang: 'ko' },
  { code: '10023084', term: 'Itching', ptCode: '10037087', currency: 'Y', lang: 'en' },
  { code: '10023084', term: '가려움', ptCode: '10037087', currency: 'Y', lang: 'ko' },
  { code: '10037087', term: 'Pruritus', ptCode: '10037087', currency: 'Y', lang: 'en' },
  { code: '10037087', term: '소양감', ptCode: '10037087', currency: 'Y', lang: 'ko' },
  { code: '10012401', term: '두드러기', ptCode: '10012401', currency: 'Y', lang: 'ko' },
  { code: '10000001', term: 'Radiculopathy', ptCode: '10000001', currency: 'Y', lang: 'en' },
  { code: '10000001', term: '신경근병증', ptCode: '10000001', currency: 'Y', lang: 'ko' },
];

function caseWith(over: Partial<AdrCase> = {}): AdrCase {
  return { ...createBlankCase(), id: 'meddra_synth', isBlank: false, ...over };
}

function likeSearcher(rows: MeddraSearchHit[]) {
  return async (query: string) => {
    const q = query.trim().toLowerCase();
    return rows.filter((row) => row.term.toLowerCase().includes(q) || row.code === q);
  };
}

const STATUS = { koCount: 10, enCount: 10, totalCount: 20 };

function response(items: MeddraInterpretationResponse['items'], notes: string[] = []): MeddraInterpretationResponse {
  return { items, notes, explicitEmpty: true };
}

const FOUR_LINE_INPUT = [
  'Assessment & Plan',
  'Reflux esophagitis, minimal',
  'Chronic superficial gastritis CLO Negative',
  '메드라 코드좀',
].join('\n');

const FOUR_LINE_RESPONSE = response([
  { spanId: 'S0001', quote: 'Assessment & Plan', role: 'context', decision: 'exclude', queries: [] },
  { spanId: 'S0002', quote: 'Reflux esophagitis, minimal', role: 'diagnosis', decision: 'lookup', queries: ['Reflux esophagitis'] },
  { spanId: 'S0003', quote: 'Chronic superficial gastritis CLO Negative', role: 'diagnosis', decision: 'lookup', queries: ['Chronic superficial gastritis'] },
  { spanId: 'S0004', quote: '메드라 코드좀', role: 'context', decision: 'exclude', queries: [] },
]);

describe('MedDRA chat input classification', () => {
  test('keeps simple terms, comma lists, clear numbered lists and explicit codes local', () => {
    const cur = caseWith();
    expect(classifyMeddraChatInput('Reflux esophagitis', cur)).toBe('simple');
    expect(classifyMeddraChatInput('Reflux oesophagitis', cur)).toBe('simple');
    expect(classifyMeddraChatInput('역류성 식도염', cur)).toBe('simple');
    expect(classifyMeddraChatInput('구역, 오심', cur)).toBe('simple');
    expect(classifyMeddraChatInput('1. 구역\n2. 오심', cur)).toBe('simple');
    expect(classifyMeddraChatInput('10038262랑 10038263 조회해줘', cur)).toBe('codes');
    expect(classifyMeddraChatInput('Past History\n당뇨\n메드라 코드 알려줘', cur)).toBe('simple');
  });

  test('routes clinical context lines and one-line/blank-line variants to contextual interpretation', () => {
    const cur = caseWith();
    expect(classifyMeddraChatInput(FOUR_LINE_INPUT, cur)).toBe('contextual');
    expect(classifyMeddraChatInput('Reflux esophagitis, minimal 메드라 코드좀', cur)).toBe('contextual');
    expect(
      classifyMeddraChatInput(
        'Assessment & Plan\n\nReflux esophagitis, minimal\n\n\nChronic superficial gastritis CLO Negative\n\n메드라 코드좀',
        cur,
      ),
    ).toBe('contextual');
    expect(classifyMeddraChatInput('Chronic superficial gastritis CLO Negative', cur)).toBe('contextual');
    expect(classifyMeddraChatInput('R/O Lt L5 radiculopathy', cur)).toBe('contextual');
    expect(classifyMeddraChatInput('R/O Lt L5 radiculopathy\n메드라 코드 알려줘', cur)).toBe('contextual');
  });
});

describe('#138 contextual MedDRA chat lookup', () => {
  test('keeps both diagnosis originals exact and does not create rows for header, minimal or CLO test', async () => {
    const interpreter = vi.fn(async (_args: { systemPrompt: string; userPrompt: string; signal?: AbortSignal }) => FOUR_LINE_RESPONSE);
    const action = await resolveContextualMeddraChat(FOUR_LINE_INPUT, caseWith({}), {
      getStatus: async () => STATUS,
      search: likeSearcher(DB),
      interpretContextWithAi: interpreter,
    });
    expect(interpreter).toHaveBeenCalledTimes(1);
    const promptArgs = interpreter.mock.calls[0][0];
    expect(promptArgs.userPrompt).toContain('[S0001] Assessment & Plan');
    expect(promptArgs.userPrompt).toContain('[S0002] Reflux esophagitis, minimal');
    expect(promptArgs.userPrompt).toContain('[S0003] Chronic superficial gastritis CLO Negative');
    expect(promptArgs.userPrompt).toContain('[S0004] 메드라 코드좀');
    expect(promptArgs.userPrompt).toContain('메드라 코드좀');
    expect(promptArgs.systemPrompt).toContain('decision');
    expect(action.meta).toBe('로컬 MedDRA 조회 · AI 용어 해석');

    const rows = action.meddraTable?.rows ?? [];
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({
      original: 'Reflux esophagitis, minimal',
      code: '10038262',
      koName: '역류성 식도염',
      enName: 'Reflux esophagitis',
      status: 'confirmed',
    });
    expect(rows[1]).toMatchObject({
      original: 'Chronic superficial gastritis CLO Negative',
      code: '10008882',
      koName: '만성 표재성 위염',
      enName: 'Chronic superficial gastritis',
      status: 'confirmed',
    });
    const originals = rows.map((row) => row.original);
    expect(originals).not.toContain('Assessment & Plan');
    expect(originals).not.toContain('minimal');
    expect(originals.some((value) => /^CLO/i.test(value))).toBe(false);
    expect(action.reply).toContain('Reflux esophagitis, minimal');
    expect(action.reply).toContain('Chronic superficial gastritis CLO Negative');
    expect(action.reply).not.toContain('Assessment & Plan');
    expect(action.meddra?.outcome).toBe('matched');
    expect(action.meddra?.items).toEqual([
      { input: 'Reflux esophagitis, minimal', matched: true },
      { input: 'Chronic superficial gastritis CLO Negative', matched: true },
    ]);

    const list = buildMeddraListCopy(rows);
    expect(list.text).toBe('역류성 식도염 (10038262)\n만성 표재성 위염 (10008882)');
    expect(list.text).not.toContain('minimal');
    expect(list.text).not.toContain('CLO');
    const table = buildMeddraTableCopy(rows);
    expect(table.text.split('\n')).toEqual([
      '구분\t한글명 (코드)\t영문 LLT명',
      '진단명\t역류성 식도염 (10038262)\tReflux esophagitis',
      '진단명\t만성 표재성 위염 (10008882)\tChronic superficial gastritis',
    ]);
    expect(table.text).not.toContain('원문');
    expect(table.text).not.toContain('Reflux esophagitis, minimal');
  });

  test('keeps exact originals for one-line and blank-line-only variants', async () => {
    const oneLine = 'Reflux esophagitis, minimal 메드라 코드좀';
    const oneLineAction = await resolveContextualMeddraChat(oneLine, caseWith({}), {
      getStatus: async () => STATUS,
      search: likeSearcher(DB),
      interpretContextWithAi: async ({ userPrompt }) => {
        expect(userPrompt).toContain('[S0001] Reflux esophagitis, minimal 메드라 코드좀');
        return response([
          { spanId: 'S0001', quote: 'Reflux esophagitis, minimal', role: 'diagnosis', decision: 'lookup', queries: ['Reflux esophagitis'] },
        ]);
      },
    });
    expect(oneLineAction.meddraTable?.rows).toHaveLength(1);
    expect(oneLineAction.meddraTable?.rows[0]).toMatchObject({
      original: 'Reflux esophagitis, minimal',
      code: '10038262',
      status: 'confirmed',
    });

    const blankVariant = [
      'Assessment & Plan',
      '',
      '',
      'Reflux esophagitis, minimal',
      '',
      'Chronic superficial gastritis CLO Negative',
      '',
      '메드라 코드좀',
      '',
    ].join('\n');
    const blankAction = await resolveContextualMeddraChat(blankVariant, caseWith({}), {
      getStatus: async () => STATUS,
      search: likeSearcher(DB),
      interpretContextWithAi: async ({ userPrompt }) => {
        expect(userPrompt).toContain('[S0002] Reflux esophagitis, minimal');
        expect(userPrompt).toContain('[S0003] Chronic superficial gastritis CLO Negative');
        return FOUR_LINE_RESPONSE;
      },
    });
    expect(blankAction.meddraTable?.rows.map((row) => [row.original, row.code])).toEqual([
      ['Reflux esophagitis, minimal', '10038262'],
      ['Chronic superficial gastritis CLO Negative', '10008882'],
    ]);
  });

  test('links evidence by span ID and quote, not response order, and rejects mismatched quotes', async () => {
    const reversed = response([
      { spanId: 'S0003', quote: 'Chronic superficial gastritis CLO Negative', role: 'diagnosis', decision: 'lookup', queries: ['Chronic superficial gastritis'] },
      { spanId: 'S0002', quote: 'Reflux esophagitis, minimal', role: 'diagnosis', decision: 'lookup', queries: ['Reflux esophagitis'] },
    ]);
    const action = await resolveContextualMeddraChat(FOUR_LINE_INPUT, caseWith({}), {
      getStatus: async () => STATUS,
      search: likeSearcher(DB),
      interpretContextWithAi: async () => reversed,
    });
    const rows = action.meddraTable?.rows ?? [];
    expect(rows.find((row) => row.original === 'Reflux esophagitis, minimal')?.code).toBe('10038262');
    expect(rows.find((row) => row.original === 'Chronic superficial gastritis CLO Negative')?.code).toBe('10008882');

    const mismatched = response([
      { spanId: 'S0002', quote: 'Chronic superficial gastritis CLO Negative', role: 'diagnosis', decision: 'lookup', queries: ['Reflux esophagitis'] },
    ]);
    const fallback = await resolveContextualMeddraChat(FOUR_LINE_INPUT, caseWith({}), {
      getStatus: async () => STATUS,
      search: likeSearcher(DB),
      interpretContextWithAi: async () => mismatched,
    });
    expect(fallback.meta).toBe('로컬 MedDRA 조회');
    expect(fallback.meddraTable?.rows.every((row) => row.status === 'needs-check')).toBe(true);
    expect(fallback.meddraTable?.rows.some((row) => row.code === '10038262')).toBe(false);
    expect(fallback.meddraTable?.rows.map((row) => row.original)).toContain('Reflux esophagitis, minimal');
  });

  test('ignores numeric codes in model label, queries and notes; only local DB codes are adopted', async () => {
    const tricky = response([
      {
        spanId: 'S0002',
        quote: 'Reflux esophagitis, minimal',
        role: 'diagnosis',
        decision: 'lookup',
        queries: ['Reflux esophagitis 10038263'],
        note: '10038263로 조회',
      },
    ], ['10099999 코드 참고']);
    const action = await resolveContextualMeddraChat(FOUR_LINE_INPUT, caseWith({}), {
      getStatus: async () => STATUS,
      search: likeSearcher(DB),
      interpretContextWithAi: async () => tricky,
    });
    const rows = action.meddraTable?.rows ?? [];
    const targetRows = rows.filter((row) => row.original === 'Reflux esophagitis, minimal');
    expect(targetRows).toHaveLength(1);
    expect(targetRows[0].code).toBe('10038262');
    expect(targetRows[0].note ?? '').not.toMatch(/10038263/);
    expect(rows.some((row) => row.status === 'needs-check' && row.original === 'Chronic superficial gastritis CLO Negative')).toBe(true);
    expect(action.reply).not.toContain('10099999');
  });

  test('defers suspected/uncertain items with 확인 필요 and keeps normal exclusions out of rows', async () => {
    const action = await resolveContextualMeddraChat('R/O Lt L5 radiculopathy\n메드라 코드좀', caseWith({}), {
      getStatus: async () => STATUS,
      search: likeSearcher(DB),
      interpretContextWithAi: async () => response([
        { spanId: 'S0001', quote: 'R/O Lt L5 radiculopathy', role: 'diagnosis', decision: 'defer', queries: ['Radiculopathy'] },
        { spanId: 'S0002', quote: '메드라 코드좀', role: 'context', decision: 'exclude', queries: [] },
      ]),
    });
    const rows = action.meddraTable?.rows ?? [];
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      original: 'R/O Lt L5 radiculopathy',
      code: '10000001',
      koName: '신경근병증',
      status: 'needs-check',
    });
    expect(rows[0].note).toBe('확인 필요');
    expect(buildMeddraListCopy(rows)).toMatchObject({
      text: '',
      excludedUnconfirmed: 1,
    });
  });

  test('keeps excluded lines excluded (no local candidate resurrection) and supports test-only notes', async () => {
    const excludedOnly = await resolveContextualMeddraChat(FOUR_LINE_INPUT, caseWith({}), {
      getStatus: async () => STATUS,
      search: likeSearcher(DB),
      interpretContextWithAi: async () => response([
        { spanId: 'S0001', quote: 'Assessment & Plan', role: 'context', decision: 'exclude', queries: [] },
        { spanId: 'S0002', quote: 'Reflux esophagitis, minimal', role: 'context', decision: 'exclude', queries: ['Reflux esophagitis'] },
      ]),
    });
    const excludedRows = excludedOnly.meddraTable?.rows ?? [];
    expect(excludedRows.some((row) => row.original === 'Reflux esophagitis, minimal')).toBe(false);
    expect(excludedRows.some((row) => row.original === 'Assessment & Plan')).toBe(false);
    expect(excludedRows.find((row) => row.original === 'Chronic superficial gastritis CLO Negative')?.status).toBe('needs-check');
    expect(excludedOnly.reply).not.toContain('10038262');

    const testQuestion = await resolveContextualMeddraChat('CLO Negative가 무슨 검사야?', caseWith({}), {
      getStatus: async () => STATUS,
      search: likeSearcher(DB),
      interpretContextWithAi: async () => response([], ['CLO 검사는 헬리코박터 신속요소분해효소 검사입니다.']),
    });
    expect(testQuestion.meddraTable?.rows ?? []).toHaveLength(0);
    expect(testQuestion.reply).toContain('헬리코박터 신속요소분해효소 검사');
    expect(testQuestion.meta).toBe('로컬 MedDRA 조회 · AI 용어 해석');
  });

  test('keeps one original with multiple candidates and different originals that share one code', async () => {
    const sameOriginal = await resolveContextualMeddraChat('역류성 식도염\n메드라 코드좀', caseWith({}), {
      getStatus: async () => STATUS,
      search: likeSearcher(DB),
      interpretContextWithAi: async () => response([
        { spanId: 'S0001', quote: '역류성 식도염', role: 'diagnosis', decision: 'lookup', queries: ['역류성 식도염'] },
      ]),
    });
    const sameOriginalRows = sameOriginal.meddraTable?.rows ?? [];
    expect(sameOriginalRows.map((row) => [row.original, row.code, row.status])).toEqual([
      ['역류성 식도염', '10038262', 'candidate'],
      ['역류성 식도염', '10038263', 'candidate'],
    ]);
    expect(buildMeddraListCopy(sameOriginalRows)).toMatchObject({ text: '', excludedUnconfirmed: 2 });
    expect(sameOriginalRows.map((row) => `${row.koName} (${row.code})`)).toEqual([
      '역류성 식도염 (10038262)',
      '역류성 식도염 (10038263)',
    ]);

    const twoOriginalsInput = [
      'Reflux esophagitis',
      'Reflux esophagitis, minimal',
      '메드라 코드좀',
    ].join('\n');
    const twoOriginals = await resolveContextualMeddraChat(twoOriginalsInput, caseWith({}), {
      getStatus: async () => STATUS,
      search: likeSearcher(DB),
      interpretContextWithAi: async () => response([
        { spanId: 'S0001', quote: 'Reflux esophagitis', role: 'diagnosis', decision: 'lookup', queries: ['Reflux esophagitis'] },
        { spanId: 'S0002', quote: 'Reflux esophagitis, minimal', role: 'diagnosis', decision: 'lookup', queries: ['Reflux esophagitis'] },
      ]),
    });
    const twoOriginalRows = twoOriginals.meddraTable?.rows ?? [];
    expect(twoOriginalRows).toHaveLength(2);
    expect(twoOriginalRows.every((row) => row.code === '10038262' && row.status === 'confirmed')).toBe(true);
    expect(twoOriginalRows.map((row) => row.original)).toEqual([
      'Reflux esophagitis',
      'Reflux esophagitis, minimal',
    ]);
  });

  test('falls back to safe needs-check originals on AI failure/cancel and distinguishes explicit empty', async () => {
    const failed = await resolveContextualMeddraChat(FOUR_LINE_INPUT, caseWith({}), {
      getStatus: async () => STATUS,
      search: likeSearcher(DB),
      interpretContextWithAi: async () => null,
    });
    expect(failed.meta).toBe('로컬 MedDRA 조회');
    const rows = failed.meddraTable?.rows ?? [];
    expect(rows.every((row) => row.status === 'needs-check' && !row.code)).toBe(true);
    expect(rows.map((row) => row.original)).toContain('Reflux esophagitis, minimal');
    expect(failed.reply).toContain('원문별로 확인이 필요한 항목만 표시');

    const empty = await resolveContextualMeddraChat(FOUR_LINE_INPUT, caseWith({}), {
      getStatus: async () => STATUS,
      search: likeSearcher(DB),
      interpretContextWithAi: async () => response([]),
    });
    expect(empty.meta).toBe('로컬 MedDRA 조회 · AI 용어 해석');
    const emptyRows = empty.meddraTable?.rows ?? [];
    expect(emptyRows.every((row) => row.status === 'needs-check')).toBe(true);
    expect(emptyRows.map((row) => row.original)).toEqual([
      'Reflux esophagitis, minimal',
      'Chronic superficial gastritis CLO Negative',
    ]);
    expect(empty.reply).not.toContain('원문별로 확인이 필요한 항목만 표시');
  });
});

describe('individual spelling, Korean-only, multi-code and one-language DB searches', () => {
  test('each English spelling resolves its own code and original; Korean-only lists both codes as unconfirmed', async () => {
    const deps = { getStatus: async () => STATUS, search: likeSearcher(DB) };
    const enUs = await resolveLocalMeddraChat('Reflux esophagitis', caseWith({}), deps);
    expect(enUs.meddraTable?.rows).toHaveLength(1);
    expect(enUs.meddraTable?.rows[0]).toMatchObject({
      original: 'Reflux esophagitis',
      code: '10038262',
      koName: '역류성 식도염',
      enName: 'Reflux esophagitis',
      status: 'confirmed',
    });
    const enUk = await resolveLocalMeddraChat('Reflux oesophagitis', caseWith({}), deps);
    expect(enUk.meddraTable?.rows).toHaveLength(1);
    expect(enUk.meddraTable?.rows[0]).toMatchObject({
      original: 'Reflux oesophagitis',
      code: '10038263',
      enName: 'Reflux oesophagitis',
      status: 'confirmed',
    });

    const koOnlySearch = await resolveLocalMeddraChat('역류성 식도염', caseWith({}), deps);
    const rows = koOnlySearch.meddraTable?.rows ?? [];
    expect(rows.map((row) => [row.original, row.code, row.koName, row.enName, row.status])).toEqual([
      ['역류성 식도염', '10038262', '역류성 식도염', 'Reflux esophagitis', 'candidate'],
      ['역류성 식도염', '10038263', '역류성 식도염', 'Reflux oesophagitis', 'candidate'],
    ]);
    const list = buildMeddraListCopy(rows);
    expect(list.text).toBe('');
    expect(list.excludedUnconfirmed).toBe(2);
    expect(buildMeddraTableCopy(rows).excludedUnconfirmed).toBe(2);
    expect(rows.map((row) => `${row.koName} (${row.code})`)).toEqual([
      '역류성 식도염 (10038262)',
      '역류성 식도염 (10038263)',
    ]);
  });

  test('two explicit codes resolve independently with originals equal to the queried codes', async () => {
    const action = await resolveLocalMeddraChat('10038262랑 10038263 조회해줘', caseWith({}), {
      getStatus: async () => STATUS,
      search: likeSearcher(DB),
    });
    const rows = action.meddraTable?.rows ?? [];
    expect(rows.map((row) => [row.original, row.code, row.koName, row.enName, row.status])).toEqual([
      ['10038262', '10038262', '역류성 식도염', 'Reflux esophagitis', 'confirmed'],
      ['10038263', '10038263', '역류성 식도염', 'Reflux oesophagitis', 'confirmed'],
    ]);
    expect(buildMeddraListCopy(rows).text).toBe('역류성 식도염 (10038262)\n역류성 식도염 (10038263)');
  });

  test('one-language DB keeps existing names/codes and marks missing language / disables hospital copy', async () => {
    const koOnly = DB.filter((row) => row.lang === 'ko');
    const koSearch = await resolveLocalMeddraChat('10038262 조회해줘', caseWith({}), {
      getStatus: async () => ({ koCount: 2, enCount: 0, totalCount: 2 }),
      search: likeSearcher(koOnly),
    });
    const koRow = koSearch.meddraTable?.rows[0];
    expect(koRow).toMatchObject({ code: '10038262', koName: '역류성 식도염', enName: undefined, status: 'confirmed' });
    expect(koSearch.reply).toContain('| 10038262 | 역류성 식도염 (10038262) | 영문명 미등록 |');
    expect(buildMeddraListCopy([koRow!]).text).toBe('역류성 식도염 (10038262)');
    expect(buildMeddraTableCopy([koRow!]).text.split('\n')[1]).toBe('용어\t역류성 식도염 (10038262)\t영문명 미등록');

    const enOnly = DB.filter((row) => row.lang === 'en');
    const enSearch = await resolveLocalMeddraChat('10038262 조회해줘', caseWith({}), {
      getStatus: async () => ({ koCount: 0, enCount: 2, totalCount: 2 }),
      search: likeSearcher(enOnly),
    });
    const enRow = enSearch.meddraTable?.rows[0];
    expect(enRow).toMatchObject({ code: '10038262', koName: undefined, enName: 'Reflux esophagitis', status: 'confirmed' });
    expect(enSearch.reply).toContain('| 10038262 | 한글명 미등록 (10038262) | Reflux esophagitis |');
    expect(buildMeddraListCopy([enRow!])).toMatchObject({ text: '', excludedMissingKo: 1 });
    expect(buildMeddraTableCopy([enRow!])).toMatchObject({ excludedMissingKo: 1 });
    expect(buildMeddraTableCopy([enRow!]).text).not.toContain('Reflux esophagitis');
  });

  test('unregistered term keeps original with a short mismatch label instead of inventing names', async () => {
    const action = await resolveLocalMeddraChat('완전없는용어 메드라 코드 알려줘', caseWith({}), {
      getStatus: async () => STATUS,
      search: likeSearcher(DB),
    });
    const rows = action.meddraTable?.rows ?? [];
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      original: '완전없는용어',
      status: 'unmatched',
      note: '로컬 DB 일치 항목 없음',
    });
    expect(rows[0].koName).toBeUndefined();
    expect(rows[0].enName).toBeUndefined();
    expect(action.meddra?.outcome).toBe('no-match');
    expect(buildMeddraListCopy(rows).excludedUnconfirmed).toBe(1);
  });
});
