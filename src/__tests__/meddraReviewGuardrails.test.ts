import { describe, expect, test, vi } from 'vitest';
import { createBlankCase } from '../data/seedCases';
import type { AdrCase } from '../types/adr';
import type { MeddraSearchHit } from '../services/tauri/meddra';
import {
  looksLikeMeddraHeaderSegment,
  meddraConfirmationBlockReason,
  meddraEvidenceContextCurrent,
  meddraPartialQuoteIssue,
  meddraTextMentionsDrug,
} from '../domain/meddraEvidence';
import { classifyMeddraChatInput } from '../domain/meddraRequest';
import { buildMeddraSourceSegments } from '../domain/meddraSources';
import { withDistilledDetail } from '../utils/detailDistill';
import { validateMeddraInterpretation } from '../workspace/meddraInterpretation';
import { resolveContextualMeddraChat } from '../workspace/meddraContextLookup';
import { resolveLocalMeddraChat } from '../workspace/meddraLookup';
import { resolveReviewMeddraExtraction } from '../workspace/meddraReviewExtraction';
import { buildReviewMeddraRows, collectReviewMeddraDescriptors } from '../workspace/meddraReviewTerms';
import { buildRowsForExplicitCode, buildRowsForQueries } from '../workspace/meddraRowBuilder';

const STATUS = { koCount: 10, enCount: 10, totalCount: 20 };

const DB: MeddraSearchHit[] = [
  { code: '10038262', ptCode: '10038262', term: '역류성 식도염', lang: 'ko', currency: 'Y' },
  { code: '10038262', ptCode: '10038262', term: 'Reflux esophagitis', lang: 'en', currency: 'Y' },
  { code: '10038263', ptCode: '10038263', term: '역류성 식도염', lang: 'ko', currency: 'Y' },
  { code: '10038263', ptCode: '10038263', term: 'Reflux oesophagitis', lang: 'en', currency: 'Y' },
  { code: '10023084', ptCode: '10023084', term: '가려움', lang: 'ko', currency: 'Y' },
  { code: '10023084', ptCode: '10023084', term: 'Pruritus', lang: 'en', currency: 'Y' },
  { code: '10008882', ptCode: '10008882', term: '만성 표재성 위염', lang: 'ko', currency: 'Y' },
  { code: '10008882', ptCode: '10008882', term: 'Chronic superficial gastritis', lang: 'en', currency: 'Y' },
  { code: '10020772', ptCode: '10020772', term: '고혈압', lang: 'ko', currency: 'Y' },
  { code: '10020772', ptCode: '10020772', term: 'Hypertension', lang: 'en', currency: 'Y' },
  { code: '10003050', ptCode: '10003050', term: '위염', lang: 'ko', currency: 'Y' },
  { code: '10003050', ptCode: '10003050', term: 'Gastritis', lang: 'en', currency: 'Y' },
];

function likeSearcher(rows: MeddraSearchHit[]) {
  return async (query: string) => {
    const q = query.trim().toLowerCase();
    return rows.filter((row) => row.term.toLowerCase().includes(q) || row.code === q);
  };
}

function caseWith(over: Partial<AdrCase> = {}): AdrCase {
  return { ...createBlankCase(), id: 'meddra_guardrails_synth', isBlank: false, ...over };
}

describe('MedDRA evidence guardrails (#143 CodeRabbit fixes)', () => {
  test('blocks Hangul negation/uncertainty without false-blocking clinical words', () => {
    expect(meddraConfirmationBlockReason('고혈압 의심')).not.toBeNull();
    expect(meddraConfirmationBlockReason('발열 부정')).not.toBeNull();
    expect(meddraConfirmationBlockReason('증상 부정함')).not.toBeNull();
    expect(meddraConfirmationBlockReason('위염 의증')).not.toBeNull();
    expect(meddraConfirmationBlockReason('부정 출혈')).toBeNull();
    expect(meddraConfirmationBlockReason('부정맥')).toBeNull();
  });

  test('detects "no evidence of" / "free of" partial quotes and sentence-boundary freshness', () => {
    expect(meddraPartialQuoteIssue('No evidence of chest pain', 'chest pain')).not.toBeNull();
    expect(meddraPartialQuoteIssue('Patient is free of fever', 'fever')).not.toBeNull();
    expect(meddraEvidenceContextCurrent(['No hypertension.'], 'hypertension.')).toBe(false);
    expect(meddraEvidenceContextCurrent(['Hypertension.'], 'Hypertension.')).toBe(true);
    expect(meddraEvidenceContextCurrent(['위염 있음. 두통 없음.'], '위염 있음.')).toBe(true);
    expect(meddraEvidenceContextCurrent(['위염 없음.'], '위염')).toBe(false);
  });

  test('tightens EMR header detection and drug token boundary matching', () => {
    expect(looksLikeMeddraHeaderSegment('Chest Pain')).toBe(false);
    expect(looksLikeMeddraHeaderSegment('Nausea')).toBe(false);
    expect(looksLikeMeddraHeaderSegment('Assessment & Plan')).toBe(true);
    expect(looksLikeMeddraHeaderSegment('Past History')).toBe(true);
    expect(looksLikeMeddraHeaderSegment('Allergies:')).toBe(true);

    expect(meddraTextMentionsDrug('가상약 AB 투여', '가상약 A', ['가상약 A', '가상약 AB'])).toBe(false);
    expect(meddraTextMentionsDrug('가상약 A를 투여', '가상약 A', ['가상약 A', '가상약 AB'])).toBe(true);
  });

  test('keeps plain unnumbered term lists simple and preserves repeated source lines', () => {
    expect(classifyMeddraChatInput('Fever\nRash\n메드라 코드 알려줘', caseWith())).toBe('simple');
    const segments = buildMeddraSourceSegments([
      { label: '상세내용', text: '2026-12-01\n합성약 A 투여\n2026-12-02\n합성약 A 투여' },
    ]);
    expect(segments.map((segment) => segment.quote)).toEqual([
      '2026-12-01',
      '합성약 A 투여',
      '2026-12-02',
      '합성약 A 투여',
    ]);
  });

  test('relabels review terms moved into rawEmr/originalDetail during auto-distill', () => {
    const previous = caseWith({
      detail: '과거력: 고혈압 있음.\n합성약 A 투여 후 발진.',
      rawEmr: '',
      meddraReviewTerms: [{
        original: '고혈압 있음.',
        role: 'history',
        decision: 'lookup',
        sourceLabel: '상세내용',
        sourceContext: '과거력: 고혈압 있음.',
        code: '10020772',
        status: 'confirmed',
      }],
    });
    const updated = withDistilledDetail(previous, previous, '합성약 A 투여 후 발진 발생.');
    expect(updated.meddraReviewTerms?.[0].sourceLabel).toBe('원시 EMR');
  });
});

describe('MedDRA interpretation, mixed code, and omission handling', () => {
  test('validates mixed term+code lines locally and catches unaddressed lines even with notes', async () => {
    const input = [
      'Reflux esophagitis, minimal',
      '가려움 (10023084)',
      '두통 (10023084)',
      '가려움 없음 (10023084)',
      '메드라 코드좀',
    ].join('\n');
    const action = await resolveContextualMeddraChat(input, caseWith(), {
      getStatus: async () => STATUS,
      search: likeSearcher(DB),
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
    expect(rows.find((row) => row.original === '가려움 (10023084)')).toMatchObject({
      code: '10023084', koName: '가려움', status: 'confirmed',
    });
    expect(rows.find((row) => row.original === '두통 (10023084)')?.status).toBe('needs-check');
    expect(rows.find((row) => row.original === '가려움 없음 (10023084)')?.status).toBe('needs-check');

    const notesOnly = await resolveContextualMeddraChat('고혈압\nCLO 검사가 뭐야?', caseWith(), {
      getStatus: async () => STATUS,
      search: likeSearcher(DB),
      interpretContextWithAi: async () => ({
        items: [],
        notes: ['CLO 검사는 요소분해효소 검사입니다.'],
        explicitEmpty: false,
      }),
    });
    expect(notesOnly.meddraTable?.rows.some((row) => row.original === '고혈압' && row.status === 'needs-check')).toBe(true);
  });

  test('demotes ungrounded indication targetDrug and negated/uncertain lookup quotes while allowing diagnosis+test result', () => {
    const segments = [
      { id: 'S0001', quote: '가상약 B는 위염 치료 목적.', sourceLabel: '입력' },
      { id: 'S0002', quote: 'No fever', sourceLabel: '입력' },
      { id: 'S0003', quote: 'R/O Lt L5 radiculopathy', sourceLabel: '입력' },
      { id: 'S0004', quote: '고혈압 의심', sourceLabel: '입력' },
      { id: 'S0005', quote: 'Chronic superficial gastritis CLO Negative', sourceLabel: '입력' },
    ];
    const validated = validateMeddraInterpretation({
      items: [
        { spanId: 'S0001', quote: '가상약 B는 위염 치료 목적.', role: 'indication', targetDrug: '가상약 A', decision: 'lookup', queries: ['위염'] },
        { spanId: 'S0002', quote: 'No fever', role: 'diagnosis', decision: 'lookup', queries: ['Fever'] },
        { spanId: 'S0003', quote: 'R/O Lt L5 radiculopathy', role: 'diagnosis', decision: 'lookup', queries: ['Radiculopathy'] },
        { spanId: 'S0004', quote: '고혈압 의심', role: 'diagnosis', decision: 'lookup', queries: ['고혈압'] },
        { spanId: 'S0005', quote: 'Chronic superficial gastritis CLO Negative', role: 'diagnosis', decision: 'lookup', queries: ['Chronic superficial gastritis'] },
      ],
      notes: [],
      explicitEmpty: true,
    }, segments, { drugNames: ['가상약 A', '가상약 B'] });

    expect(validated.concepts.find((c) => c.spanId === 'S0001')).toMatchObject({
      decision: 'defer', note: '대상 약물 근거 확인 필요',
    });
    expect(validated.concepts.find((c) => c.spanId === 'S0002')?.decision).toBe('defer');
    expect(validated.concepts.find((c) => c.spanId === 'S0003')?.decision).toBe('defer');
    expect(validated.concepts.find((c) => c.spanId === 'S0004')?.decision).toBe('defer');
    expect(validated.concepts.find((c) => c.spanId === 'S0005')?.decision).toBe('lookup');
  });

  test('runs stem fallback when AI expansion returns only unmatched code-less rows', async () => {
    const action = await resolveLocalMeddraChat('특수위염 미상소견', caseWith(), {
      getStatus: async () => STATUS,
      search: async (query: string) => {
        if (query.trim() === '특수위염') return DB.filter((row) => row.code === '10003050');
        return likeSearcher(DB)(query);
      },
      expandUnmatchedWithAi: async () => [{
        input: '특수위염 미상소견',
        concepts: [{ label: '특수위염 미상소견', queries: ['존재하지않는표준용어'] }],
      }],
    });
    const rows = action.meddraTable?.rows ?? [];
    expect(rows.some((row) => row.code === '10003050')).toBe(true);
  });
});

describe('MedDRA review extraction, ambiguity, and search error handling', () => {
  test('emits needs-check for rejected segments and keeps earlier terms on per-term search error', async () => {
    const cur = caseWith({ detail: '과거력: 천식.\n고혈압 있음.\n위염 있음.' });
    const result = await resolveReviewMeddraExtraction({
      curCase: cur,
      rawTerms: [
        { spanId: 'S0001', quote: '잘못된 인용', role: 'history', decision: 'lookup', queries: ['천식'] },
        { spanId: 'S0002', quote: '고혈압 있음.', role: 'history', decision: 'lookup', queries: ['고혈압'] },
        { spanId: 'S0003', quote: '위염 있음.', role: 'diagnosis', decision: 'lookup', queries: ['위염'] },
      ],
      search: async (query) => {
        if (query.includes('위염')) throw new Error('sqlite busy');
        return likeSearcher(DB)(query);
      },
    });
    expect(result.terms.find((term) => term.original === '과거력: 천식.')).toMatchObject({
      role: 'history', status: 'needs-check', note: '원문 인용 검증 실패 — 확인 필요',
    });
    expect(result.terms.find((term) => term.original === '고혈압 있음.')).toMatchObject({
      code: '10020772', status: 'confirmed',
    });
    expect(result.terms.find((term) => term.original === '위염 있음.')).toMatchObject({
      status: 'needs-check',
    });
    expect(result.terms.find((term) => term.original === '위염 있음.')?.note).toContain('조회 실패');
  });

  test('does not auto-confirm ambiguous Korean codeHint and stores re-resolved row.code in applyTargets', async () => {
    const cur = caseWith({
      dx: '역류성 식도염',
      adrRows: [{
        term: '역류성 식도염', meddra: '10038262', startDate: '', endDate: '',
        timeNote: '', outcome: '', sae: '', action: '',
      }],
    });
    const resolved = await buildReviewMeddraRows({
      curCase: cur,
      descriptors: collectReviewMeddraDescriptors(cur),
      search: likeSearcher(DB),
      status: STATUS,
    });
    const adrRows = resolved.rows.filter((row) => row.role === 'adverse_reaction');
    expect(adrRows.map((row) => [row.code, row.status])).toEqual([
      ['10038262', 'candidate'],
      ['10038263', 'candidate'],
    ]);

    const staleCase = caseWith({
      adrRows: [{
        term: '가려움', meddra: '10003050', startDate: '', endDate: '',
        timeNote: '', outcome: '', sae: '', action: '',
      }],
    });
    const staleResolved = await buildReviewMeddraRows({
      curCase: staleCase,
      descriptors: collectReviewMeddraDescriptors(staleCase),
      search: likeSearcher(DB),
      status: STATUS,
    });
    const adrRow = staleResolved.rows.find((row) => row.role === 'adverse_reaction' && row.code === '10023084');
    expect(adrRow).toBeTruthy();
    expect(staleResolved.applyTargets.get(adrRow!.id)?.code).toBe('10023084');
  });

  test('keeps Korean original ambiguous even when model emits an English query and distinguishes explicit code search failure', async () => {
    const bothQueries = await buildRowsForQueries(['Reflux esophagitis', '역류성 식도염'], {
      original: '역류성 식도염',
      role: 'diagnosis',
      idPrefix: 'q1',
      search: likeSearcher(DB),
    });
    expect(bothQueries.map((row) => [row.code, row.status])).toEqual([
      ['10038262', 'candidate'],
      ['10038263', 'candidate'],
    ]);

    const enOnlyQuery = await buildRowsForQueries(['Reflux esophagitis'], {
      original: '역류성 식도염',
      role: 'diagnosis',
      idPrefix: 'q2',
      search: likeSearcher(DB),
    });
    expect(enOnlyQuery.map((row) => [row.code, row.status])).toEqual([
      ['10038262', 'candidate'],
      ['10038263', 'candidate'],
    ]);

    const thrown = await buildRowsForExplicitCode('10023084', '10023084', {
      original: '10023084',
      role: 'general',
      idPrefix: 'e1',
      search: vi.fn(async () => { throw new Error('db error'); }),
    });
    expect(thrown[0]).toMatchObject({ status: 'needs-check' });
    expect(thrown[0].note).toContain('조회 실패');

    const nullResult = await buildRowsForExplicitCode('10023084', '10023084', {
      original: '10023084',
      role: 'general',
      idPrefix: 'e2',
      search: vi.fn(async () => null),
    });
    expect(nullResult[0]).toMatchObject({ status: 'needs-check' });
  });

  test('preserves extra concept on mixed term+code line, keeps defer block reason, and preserves codeHint lookup error note', async () => {
    const multiLine = 'Reflux esophagitis, minimal; 가려움 (10023084)\n메드라 코드좀';
    const multi = await resolveContextualMeddraChat(multiLine, caseWith(), {
      getStatus: async () => STATUS,
      search: likeSearcher(DB),
      interpretContextWithAi: async () => ({
        items: [{
          spanId: 'S0001',
          quote: 'Reflux esophagitis, minimal',
          role: 'diagnosis',
          decision: 'lookup',
          queries: ['Reflux esophagitis'],
        }],
        notes: [],
        explicitEmpty: true,
      }),
    });
    const multiRows = multi.meddraTable?.rows ?? [];
    expect(multiRows.some((row) => row.original === 'Reflux esophagitis, minimal' && row.code === '10038262')).toBe(true);
    expect(multiRows.some((row) => row.code === '10023084')).toBe(true);

    const negatedMixed = await resolveContextualMeddraChat('가려움 없음 (10023084)\n메드라 코드좀', caseWith(), {
      getStatus: async () => STATUS,
      search: likeSearcher(DB),
      interpretContextWithAi: async () => ({ items: [], notes: [], explicitEmpty: true }),
    });
    expect(negatedMixed.meddraTable?.rows[0]?.note).toContain('부정');

    const failCase = caseWith({
      adrRows: [{
        term: '가려움', meddra: '10023084', startDate: '', endDate: '',
        timeNote: '', outcome: '', sae: '', action: '',
      }],
    });
    const failResolved = await buildReviewMeddraRows({
      curCase: failCase,
      descriptors: collectReviewMeddraDescriptors(failCase),
      search: vi.fn(async () => { throw new Error('sqlite busy'); }),
      status: STATUS,
    });
    expect(failResolved.rows[0]).toMatchObject({ code: '10023084', status: 'needs-check' });
    expect(failResolved.rows[0].note).toContain('조회 실패');
  });

  test('clears ungrounded targetDrug, keeps rejected segment beside exclude, guards row builders directly, and honors exclude/defer on mixed lines', async () => {
    const ungroundedChat = await resolveContextualMeddraChat('위염 치료 목적.\n메드라 코드좀', caseWith(), {
      getStatus: async () => STATUS,
      search: likeSearcher(DB),
      interpretContextWithAi: async () => ({
        items: [{
          spanId: 'S0001',
          quote: '위염 치료 목적.',
          role: 'indication',
          targetDrug: '가상약 A',
          decision: 'lookup',
          queries: ['위염'],
        }],
        notes: [],
        explicitEmpty: true,
      }),
    });
    expect(ungroundedChat.meddraTable?.rows[0]).toMatchObject({ status: 'needs-check' });
    expect(ungroundedChat.meddraTable?.rows[0]?.targetDrug).toBeUndefined();

    const sameSpan = await resolveReviewMeddraExtraction({
      curCase: caseWith({ detail: '과거력: 천식.' }),
      rawTerms: [
        { spanId: 'S0001', quote: '과거력: 천식.', role: 'context', decision: 'exclude', queries: [] },
        { spanId: 'S0001', quote: '존재하지 않는 인용', role: 'history', decision: 'lookup', queries: ['천식'] },
      ],
      search: likeSearcher(DB),
    });
    expect(sameSpan.terms.some((term) => term.original === '과거력: 천식.' && term.status === 'needs-check')).toBe(true);

    const directNegated = await buildRowsForQueries(['Fever'], {
      original: 'No fever',
      role: 'diagnosis',
      decision: 'lookup',
      idPrefix: 'neg',
      search: async (query) => query.toLowerCase() === 'fever'
        ? [{ code: '10016558', ptCode: '10016558', term: 'Fever', lang: 'en', currency: 'Y' }]
        : [],
    });
    expect(directNegated[0]?.status).toBe('needs-check');

    const directDiagTest = await buildRowsForQueries(['Chronic superficial gastritis'], {
      original: 'Chronic superficial gastritis CLO Negative',
      role: 'diagnosis',
      decision: 'lookup',
      idPrefix: 'dt',
      search: likeSearcher(DB),
    });
    expect(directDiagTest[0]).toMatchObject({ code: '10008882', status: 'confirmed' });

    const directExplicitNegated = await buildRowsForExplicitCode('가려움 없음 (10023084)', '10023084', {
      original: '가려움 없음 (10023084)',
      role: 'general',
      decision: 'lookup',
      idPrefix: 'eneg',
      search: likeSearcher(DB),
    });
    expect(directExplicitNegated[0]?.status).toBe('needs-check');

    const mixedExcluded = await resolveContextualMeddraChat('가려움 (10023084)\n메드라 코드좀', caseWith(), {
      getStatus: async () => STATUS,
      search: likeSearcher(DB),
      interpretContextWithAi: async () => ({
        items: [{
          spanId: 'S0001',
          quote: '가려움 (10023084)',
          role: 'context',
          decision: 'exclude',
          queries: [],
        }],
        notes: [],
        explicitEmpty: true,
      }),
    });
    expect(mixedExcluded.meddraTable?.rows ?? []).toHaveLength(0);

    const mixedDeferred = await resolveContextualMeddraChat('가려움 (10023084)\n메드라 코드좀', caseWith(), {
      getStatus: async () => STATUS,
      search: likeSearcher(DB),
      interpretContextWithAi: async () => ({
        items: [{
          spanId: 'S0001',
          quote: '가려움 (10023084)',
          role: 'diagnosis',
          decision: 'defer',
          queries: ['가려움'],
          note: '과거 증상 가능성',
        }],
        notes: [],
        explicitEmpty: true,
      }),
    });
    expect(mixedDeferred.meddraTable?.rows[0]).toMatchObject({ code: '10023084', status: 'needs-check' });
    expect(mixedDeferred.meddraTable?.rows[0]?.note).toContain('과거 증상 가능성');
  });
});
