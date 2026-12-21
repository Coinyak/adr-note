import { describe, expect, test, vi } from 'vitest';
import { createBlankCase } from '../data/seedCases';
import type { AdrCase } from '../types/adr';
import type { MeddraSearchHit } from '../services/tauri/meddra';
import { parseAdrUpdateResponse } from '../domain/adrUpdate';
import { applyParsedReview } from '../workspace/reviewResult';
import {
  buildMeddraListCopy,
  buildMeddraTableCopy,
  splitMeddraPhrases,
} from '../domain/meddraTable';
import {
  classifyMeddraChatInput,
  filterMeddraLookupContextTerms,
} from '../domain/meddraRequest';
import {
  extractMeddraLookupTerms,
  isMeddraLookupRequest,
} from '../domain/chatActions';
import {
  enrichCaseMeddra,
  lookupMeddraForTerms,
  pickAutoMeddraHit,
} from '../workspace/meddraLookup';
import {
  buildReviewMeddraRows,
  collectReviewMeddraDescriptors,
} from '../workspace/meddraReviewTerms';
import { resolveReviewMeddraExtraction } from '../workspace/meddraReviewExtraction';
import { resolveContextualMeddraChat } from '../workspace/meddraContextLookup';
import { buildMeddraPromptContext } from '../workspace/meddraPromptContext';
import { meddraConfirmationBlockReason } from '../domain/meddraEvidence';

const DB_ROWS: Array<[string, string, string]> = [
  ['10999991', '가상식도염', 'Reflux esophagitis'],
  ['10999992', '가상식도염', 'Reflux oesophagitis'],
  ['10999993', '두통', 'Headache'],
  ['10999994', '흉통', 'Chest pain'],
  ['10999995', '위염', 'Gastritis'],
];

const DB: MeddraSearchHit[] = DB_ROWS.flatMap(([code, ko, en]) =>
  ['ko', 'en'].map((lang) => ({
    code,
    ptCode: code,
    term: lang === 'ko' ? ko : en,
    lang,
    currency: 'Y',
  })),
);

function backend(rows: MeddraSearchHit[]) {
  const koCount = rows.filter((row) => row.lang === 'ko').length;
  const status = { totalCount: rows.length, koCount, enCount: rows.length - koCount };
  return {
    status,
    getStatus: async () => status,
    search: async (query: string) =>
      rows.filter((row) => row.code === query || row.term.toLowerCase().includes(query.toLowerCase())),
  };
}

const dict = backend(DB);
const baseCase = { ...createBlankCase(), id: 'confirmation_synth', isBlank: false };

function adrCase(term: string): AdrCase {
  return {
    ...baseCase,
    adrRows: [{
      term, meddra: '', startDate: '', endDate: '', timeNote: '', outcome: '', sae: '', action: '',
    }],
  };
}

async function autoMap(cur: AdrCase, source = dict): Promise<AdrCase> {
  const map = await lookupMeddraForTerms(cur.adrRows.map((row) => row.term), undefined, source.search);
  return enrichCaseMeddra(cur, map);
}

async function panel(curCase: AdrCase, source = dict) {
  const { rows, applyTargets } = await buildReviewMeddraRows({
    curCase,
    descriptors: collectReviewMeddraDescriptors(curCase),
    ...source,
  });
  return { rows, applyTargets, bulk: buildMeddraListCopy(rows).text };
}

describe('unified confirmation criteria across review and automatic mapping', () => {
  test('same-name duplicate dictionary codes stay candidates regardless of lookup order', async () => {
    const duplicate = adrCase('가상식도염');
    const before = await panel(duplicate);
    expect(before.rows).toHaveLength(2);
    expect(before.rows.every((row) => row.status === 'candidate')).toBe(true);
    expect(before.bulk).toBe('');

    const mapped = await autoMap(duplicate);
    const reversed = await autoMap(duplicate, backend([...DB].reverse()));
    expect(mapped.adrRows[0].meddra).toBe('');
    expect(reversed.adrRows[0].meddra).toBe('');
    expect(mapped.meddra).toEqual([]);
    expect((await panel(mapped)).bulk).toBe('');
    expect((await panel(reversed)).bulk).toBe('');
    expect(pickAutoMeddraHit('가상식도염', DB)).toBeNull();
    expect(pickAutoMeddraHit('가상식도염', [...DB].reverse())).toBeNull();
  });

  test('English-only dictionary does not fabricate a Korean hospital copy value', async () => {
    const enOnly = backend(DB.filter((row) => row.lang === 'en'));
    const mapped = await autoMap(adrCase('Headache'), enOnly);
    expect(mapped.adrRows[0].meddra).toBe('10999993');
    expect(mapped.meddra[0].source).toBe('auto');
    expect(mapped.meddra[0].ko).toBe('');
    const result = await panel(mapped, enOnly);
    expect(result.bulk).toBe('');
    expect(result.rows[0].koName).toBeUndefined();
    expect(result.rows[0].enName).toBe('Headache');
    expect(buildMeddraTableCopy(result.rows).excludedMissingKo).toBe(1);
  });

  test('deleted ADR rows do not resurrect confirmed rows from auto-created tags', async () => {
    const mapped = await autoMap(adrCase('두통'));
    expect(mapped.meddra).toHaveLength(1);
    expect(mapped.meddra[0].source).toBe('auto');
    const gone = await panel({ ...mapped, adrRows: [] });
    expect(gone.bulk).toBe('');
    expect(gone.rows).toHaveLength(0);
  });

  test('AI-proposed code missing from dictionary stays unverified and outside bulk copy', async () => {
    const parsed = parseAdrUpdateResponse('```adr-update\n' + JSON.stringify({
      adrRows: [{ term: '두통', meddra: '10999990' }],
    }) + '\n```');
    if (!parsed.ok) throw new Error('fixture parse failed');
    const initial = { ...baseCase, detail: '두통 발생.' };
    const applied = applyParsedReview({
      working: initial,
      parsed,
      sourceDetail: initial.detail,
      sourceRawEmr: '',
      reportProgress: () => {},
    });
    expect(applied.working.adrRows[0].meddra).toBe('10999990');
    expect(applied.working.meddra[0]?.source).toBe('auto');
    const unverified = await panel(await autoMap(applied.working));
    expect(unverified.bulk).not.toContain('10999990');
    const row = unverified.rows.find((item) => item.original === '두통');
    expect(row).toMatchObject({ code: '10999990', status: 'needs-check' });
    expect(row?.koName).toBeUndefined();
    expect(unverified.rows.some((item) => item.code === '10999990' && item.status === 'confirmed')).toBe(false);
  });

  test('stale indication code hint is ignored and the current indication is re-resolved', async () => {
    const cur = {
      ...baseCase,
      suspectRows: [{ drug: '가상약 A', indication: '두통', meddraCode: '10999995' }],
    };
    const edited = await panel(cur as AdrCase);
    expect(edited.bulk).not.toContain('10999995');
    expect(edited.rows.find((row) => row.role === 'suspect_indication')).toMatchObject({
      original: '두통',
      code: '10999993',
      koName: '두통',
      targetDrug: '가상약 A',
    });
  });
});

describe('#138 structured fields, negation and evidence freshness', () => {
  test('structured diagnosis keeps trailing qualifiers and splits real comma lists', async () => {
    expect(splitMeddraPhrases('Reflux esophagitis, minimal')).toEqual(['Reflux esophagitis, minimal']);
    expect(splitMeddraPhrases('Reflux esophagitis, grade A')).toEqual(['Reflux esophagitis, grade A']);
    expect(splitMeddraPhrases('고혈압, 당뇨병')).toEqual(['고혈압', '당뇨병']);
    const split = await panel({ ...baseCase, dx: 'Reflux esophagitis, minimal' });
    expect(split.rows.some((row) => row.original === 'Reflux esophagitis, minimal')).toBe(true);
    expect(split.rows.some((row) => row.original === 'minimal')).toBe(false);
    const confirmed = split.rows.find((row) => row.original === 'Reflux esophagitis, minimal');
    expect(confirmed).toMatchObject({ code: '10999991', status: 'confirmed' });
  });

  test('negated structured diagnosis is never auto-confirmed', async () => {
    expect(meddraConfirmationBlockReason('No evidence of chest pain')).not.toBeNull();
    const denied = await panel({ ...baseCase, dx: 'No evidence of chest pain' });
    expect(denied.bulk).toBe('');
    expect(denied.rows.some((row) => row.status === 'confirmed')).toBe(false);
  });

  test('indication target must be grounded in the quoted evidence or surrounding segment', async () => {
    const evidence: AdrCase = {
      ...baseCase,
      detail: '위염 치료를 위해 가상약 A 투여.',
      suspectRows: ['가상약 A', '가상약 B'].map((drug) => ({
        drug, kpicQuery: '', dose: '', doseNote: '', freq: '', interval: '',
        startDate: '', endDate: '', indication: '', meddraCode: '', action: '', rechallenge: '', lot: '',
      })),
    };
    const extract = async (targetDrug: string) => resolveReviewMeddraExtraction({
      curCase: evidence,
      ...dict,
      rawTerms: [{
        spanId: 'S0001',
        quote: evidence.detail,
        role: 'indication',
        decision: 'lookup',
        targetDrug,
        queries: ['위염'],
      }],
    });
    const matched = await extract('가상약 A');
    const matchedPanel = await panel({ ...evidence, meddraReviewTerms: matched.terms });
    expect(matchedPanel.rows.find((row) => row.role === 'suspect_indication')).toMatchObject({
      targetDrug: '가상약 A',
      status: 'confirmed',
      code: '10999995',
    });
    expect(matchedPanel.bulk).toBe('위염 (10999995)');

    const mismatched = await extract('가상약 B');
    expect(mismatched.terms[0]).toMatchObject({ decision: 'defer', status: 'needs-check' });
    const mismatchedPanel = await panel({ ...evidence, meddraReviewTerms: mismatched.terms });
    expect(mismatchedPanel.bulk).toBe('');
    expect(mismatchedPanel.rows.find((row) => row.role === 'suspect_indication')?.status).toBe('needs-check');
  });

  test('editing source text into negation invalidates previously confirmed stored evidence', async () => {
    const story: AdrCase = { ...baseCase, detail: '위염 있음.' };
    const { terms } = await resolveReviewMeddraExtraction({
      curCase: story,
      ...dict,
      rawTerms: [{ spanId: 'S0001', quote: '위염', role: 'diagnosis', decision: 'lookup', queries: ['위염'] }],
    });
    expect(terms[0].sourceContext).toBe('위염 있음.');
    const current = await panel({ ...story, meddraReviewTerms: terms });
    expect(current.bulk).toBe('위염 (10999995)');
    const stale = await panel({ ...story, detail: '위염 없음.', meddraReviewTerms: terms });
    expect(stale.bulk).toBe('');
    expect(stale.rows).toHaveLength(0);
  });

  test('stored evidence is demoted when the dictionary no longer validates its code', async () => {
    const story: AdrCase = { ...baseCase, detail: '위염 있음.' };
    const { terms } = await resolveReviewMeddraExtraction({
      curCase: story,
      ...dict,
      rawTerms: [{ spanId: 'S0001', quote: '위염 있음.', role: 'diagnosis', decision: 'lookup', queries: ['위염'] }],
    });
    const withoutCode = await panel(
      { ...story, meddraReviewTerms: terms },
      backend(DB.filter((row) => row.code !== '10999995')),
    );
    expect(withoutCode.bulk).toBe('');
    expect(withoutCode.rows[0]).toMatchObject({ status: 'needs-check' });
    expect(withoutCode.rows[0].koName).toBeUndefined();
  });
});

describe('request routing and contextual evidence boundaries', () => {
  test('blank lines do not turn a combined judgment request into a direct local lookup', () => {
    const msg = '메드라 코드좀\n1. Fever\n2. Rash\n약물과 인과성도 판단해줘';
    const blankVariant = msg.replace('약물과', '\n약물과');
    expect(isMeddraLookupRequest(msg)).toBe(false);
    expect(isMeddraLookupRequest(blankVariant)).toBe(false);
    expect(filterMeddraLookupContextTerms(['Fever', 'Rash', '약물과 인과성도 판단해줘'])).toEqual(['Fever', 'Rash']);
  });

  test('judgment request term is not searched in local prompt context', async () => {
    const search = vi.fn(async (query: string) =>
      DB.filter((row) => row.term.includes(query) || row.code === query));
    const context = await buildMeddraPromptContext(
      '메드라 코드좀\n1. Fever\n2. Rash\n약물과 인과성도 판단해줘',
      baseCase,
      undefined,
      { getStatus: async () => dict.status, search },
    );
    expect(context).not.toContain('약물과 인과성도 판단해줘');
    expect(search.mock.calls.some((call) => String(call[0]).includes('인과성'))).toBe(false);
  });

  test('unlisted qualifiers and mixed explicit code/context input use contextual interpretation', () => {
    const cur = caseWith();
    const grade = 'Reflux esophagitis, grade A 메드라 코드좀';
    expect(classifyMeddraChatInput(grade, cur)).toBe('contextual');
    const parts = extractMeddraLookupTerms(grade, cur).terms;
    expect(classifyMeddraChatInput(grade, cur) === 'contextual' || !parts.includes('grade A')).toBe(true);

    expect(classifyMeddraChatInput('Reflux esophagitis, minimal\n10023084\n메드라 코드좀', cur)).toBe('contextual');
    expect(classifyMeddraChatInput('10023084랑 10037087 조회해줘', cur)).toBe('codes');
    expect(classifyMeddraChatInput('10023084', cur)).toBe('codes');
    expect(classifyMeddraChatInput('구역, 오심', cur)).toBe('simple');
  });

  test('mixed explicit code plus contextual note still validates the typed code locally', async () => {
    const cur = caseWith();
    const input = ['Reflux esophagitis, minimal', '10023084', '메드라 코드좀'].join('\n');
    const action = await resolveContextualMeddraChat(input, cur, {
      ...dict,
      search: async (query: string) => (query === '10023084'
        ? [{ code: '10023084', ptCode: '10023084', term: '가려움', lang: 'ko', currency: 'Y' }]
        : dict.search(query)),
      interpretContextWithAi: async () => ({
        items: [{
          spanId: 'S0001', quote: 'Reflux esophagitis, minimal', role: 'diagnosis',
          decision: 'lookup', queries: ['Reflux esophagitis'],
        }],
        notes: [],
        explicitEmpty: true,
      }),
    });
    const rows = action.meddraTable?.rows ?? [];
    const codeRow = rows.find((row) => row.original === '10023084');
    expect(codeRow).toMatchObject({ code: '10023084', koName: '가려움', status: 'confirmed' });
    const diagnosis = rows.find((row) => row.original === 'Reflux esophagitis, minimal');
    expect(diagnosis).toMatchObject({ code: '10999991', status: 'confirmed' });
    expect(rows.some((row) => /^\d{8}$/.test(row.original) && row.original !== '10023084')).toBe(false);
  });

  test('model partial quote does not confirm truncated original and omitted clinical segment is marked', async () => {
    const issue = [
      'Assessment & Plan',
      'Reflux esophagitis, minimal',
      'Chronic superficial gastritis CLO Negative',
      '메드라 코드좀',
    ].join('\n');
    const partial = await resolveContextualMeddraChat(issue, caseWith(), {
      ...dict,
      interpretContextWithAi: async () => ({
        items: [{
          spanId: 'S0002', quote: 'Reflux esophagitis', role: 'diagnosis',
          decision: 'lookup', queries: ['Reflux esophagitis'],
        }],
        notes: [],
        explicitEmpty: true,
      }),
    });
    const rows = partial.meddraTable?.rows ?? [];
    expect(rows.some((row) => row.status === 'confirmed' && row.original === 'Reflux esophagitis')).toBe(false);
    expect(rows.find((row) => row.original === 'Reflux esophagitis, minimal')?.status).toBe('needs-check');
    expect(rows.find((row) => row.original === 'Chronic superficial gastritis CLO Negative')).toMatchObject({
      status: 'needs-check',
    });
    expect(rows.some((row) => row.original === 'Assessment & Plan')).toBe(false);
    expect(buildMeddraListCopy(rows).text).toBe('');
  });

  test('model explicit exclusion is not re-added as a candidate or omission row', async () => {
    const issue = [
      'Assessment & Plan',
      'Reflux esophagitis, minimal',
      'Chronic superficial gastritis CLO Negative',
      '메드라 코드좀',
    ].join('\n');
    const action = await resolveContextualMeddraChat(issue, caseWith(), {
      ...dict,
      interpretContextWithAi: async () => ({
        items: [
          { spanId: 'S0001', quote: 'Assessment & Plan', role: 'context', decision: 'exclude', queries: [] },
          { spanId: 'S0002', quote: 'Reflux esophagitis, minimal', role: 'diagnosis', decision: 'lookup', queries: ['Reflux esophagitis'] },
          { spanId: 'S0003', quote: 'Chronic superficial gastritis CLO Negative', role: 'context', decision: 'exclude', queries: ['Reflux esophagitis'] },
          { spanId: 'S0004', quote: '메드라 코드좀', role: 'context', decision: 'exclude', queries: [] },
        ],
        notes: [],
        explicitEmpty: true,
      }),
    });
    const rows = action.meddraTable?.rows ?? [];
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ original: 'Reflux esophagitis, minimal', code: '10999991', status: 'confirmed' });
  });
});

function caseWith(over: Partial<AdrCase> = {}): AdrCase {
  return { ...createBlankCase(), id: 'meddra_reg_synth', isBlank: false, ...over };
}
