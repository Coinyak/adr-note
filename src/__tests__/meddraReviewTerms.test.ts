import { describe, expect, test } from 'vitest';
import { createBlankCase, DEFAULT_REPORT_CONFIG } from '../data/seedCases';
import type { AdrCase } from '../types/adr';
import type { MeddraSearchHit } from '../services/tauri/meddra';
import { buildMeddraListCopy, buildMeddraTableCopy } from '../domain/meddraTable';
import {
  buildReviewMeddraRows,
  collectReviewMeddraDescriptors,
  buildReviewMeddraRowsWithoutDictionary,
} from '../workspace/meddraReviewTerms';
import {
  buildMeddraReviewSources,
  parseReviewMeddraTermsFromReply,
  resolveReviewMeddraExtraction,
} from '../workspace/meddraReviewExtraction';
import { buildReportSystemPrompt } from '../utils/chatPrompt';
import { buildStepAPrompt } from '../utils/promptStages';

const DB: MeddraSearchHit[] = [
  { code: '10020772', term: '고혈압', ptCode: '10020772', currency: 'Y', lang: 'ko' },
  { code: '10020772', term: 'Hypertension', ptCode: '10020772', currency: 'Y', lang: 'en' },
  { code: '10012601', term: '당뇨병', ptCode: '10012601', currency: 'Y', lang: 'ko' },
  { code: '10012601', term: 'Diabetes mellitus', ptCode: '10012601', currency: 'Y', lang: 'en' },
  { code: '10003050', term: '위염', ptCode: '10003050', currency: 'Y', lang: 'ko' },
  { code: '10003050', term: 'Gastritis', ptCode: '10003050', currency: 'Y', lang: 'en' },
  { code: '10012401', term: '두드러기', ptCode: '10012401', currency: 'Y', lang: 'ko' },
  { code: '10012401', term: 'Urticaria', ptCode: '10012401', currency: 'Y', lang: 'en' },
  { code: '10000004', term: '발진', ptCode: '10000004', currency: 'Y', lang: 'ko' },
  { code: '10000004', term: 'Rash', ptCode: '10000004', currency: 'Y', lang: 'en' },
  { code: '10000003', term: '심부전', ptCode: '10000003', currency: 'Y', lang: 'ko' },
  { code: '10000003', term: 'Cardiac failure', ptCode: '10000003', currency: 'Y', lang: 'en' },
];

function likeSearcher(rows: MeddraSearchHit[]) {
  return async (query: string) => {
    const q = query.trim().toLowerCase();
    return rows.filter((row) => row.term.toLowerCase().includes(q) || row.code === q);
  };
}

const STATUS = { koCount: 12, enCount: 12, totalCount: 24 };

function caseWith(over: Partial<AdrCase> = {}): AdrCase {
  return {
    ...createBlankCase(),
    id: 'review_meddra_synth',
    isBlank: false,
    title: '합성 리뷰',
    detail: [
      '과거력: 고혈압으로 약물 복용 중.',
      '가족력: 당뇨병.',
      'R/O 위염.',
      '가상약 A는 고혈압 치료 목적으로 투여.',
      '가상약 B는 위염 목적으로 투여.',
      '발진 발생.',
    ].join('\n'),
    rawEmr: '과거력: 고혈압으로 약물 복용 중.\n가상약 A는 고혈압 치료 목적으로 투여.',
    dx: '고혈압, 당뇨병',
    suspectRows: [
      {
        drug: '가상약 A 10mg PO', kpicQuery: '가상약 A', dose: '1', doseNote: '', freq: '1', interval: '1',
        startDate: '', endDate: '', indication: '고혈압, 위염', meddraCode: '', action: '', rechallenge: '', lot: '',
      },
    ],
    concomRows: [
      {
        drug: '가상약 B 5mg PO', kpicQuery: '가상약 B', dose: '1', doseNote: '', freq: '1', interval: '1',
        startDate: '', endDate: '', indication: '당뇨병', meddraCode: '', action: '', note: '',
      },
    ],
    adrRows: [
      { term: '두드러기', meddra: '10012401', startDate: '', endDate: '', timeNote: '', outcome: '', sae: '', action: '' },
    ],
    meddra: [
      { ko: '레거시용어', en: 'Legacy term', code: '10000099' },
    ],
    ...over,
  };
}

function spanFor(cur: AdrCase, substring: string): { spanId: string; quote: string } {
  const { segments } = buildMeddraReviewSources(cur);
  const segment = segments.find((item) => item.quote.includes(substring));
  if (!segment) throw new Error(`missing span for ${substring}`);
  return { spanId: segment.id, quote: substring };
}

describe('review MedDRA structured descriptors and dictionary rows', () => {
  test('collects diagnoses, per-drug indications, adverse reactions and legacy tags with exact originals', () => {
    const cur = caseWith();
    const descriptors = collectReviewMeddraDescriptors(cur);
    const dx = descriptors.filter((item) => item.role === 'diagnosis').map((item) => item.original);
    expect(dx).toEqual(['고혈압', '당뇨병']);
    const suspect = descriptors.filter((item) => item.role === 'suspect_indication');
    expect(suspect.map((item) => [item.original, item.targetDrug])).toEqual([
      ['고혈압', '가상약 A 10mg PO'],
      ['위염', '가상약 A 10mg PO'],
    ]);
    const concom = descriptors.filter((item) => item.role === 'concom_indication');
    expect(concom.map((item) => [item.original, item.targetDrug])).toEqual([
      ['당뇨병', '가상약 B 5mg PO'],
    ]);
    const adr = descriptors.filter((item) => item.role === 'adverse_reaction');
    expect(adr[0]).toMatchObject({ original: '두드러기', codeHint: '10012401' });
    expect(adr.some((item) => item.originalMissing && item.codeHint === '10000099')).toBe(true);
  });

  test('resolves LLT rows, keeps same code in different roles/drugs, and links ADR apply targets only to ADR rows', async () => {
    const cur = caseWith();
    const descriptors = collectReviewMeddraDescriptors(cur);
    const { rows, applyTargets } = await buildReviewMeddraRows({
      curCase: cur,
      descriptors,
      search: likeSearcher(DB),
      status: STATUS,
    });
    const hypertension = rows.filter((row) => row.code === '10020772');
    expect(hypertension.map((row) => [row.original, row.role, row.targetDrug])).toEqual([
      ['고혈압', 'diagnosis', undefined],
      ['고혈압', 'suspect_indication', '가상약 A 10mg PO'],
    ]);
    expect(rows.find((row) => row.original === '당뇨병' && row.role === 'concom_indication')).toMatchObject({
      code: '10012601',
      koName: '당뇨병',
      enName: 'Diabetes mellitus',
      targetDrug: '가상약 B 5mg PO',
    });
    const adr = rows.find((row) => row.role === 'adverse_reaction' && row.original === '두드러기');
    expect(adr).toMatchObject({ code: '10012401', koName: '두드러기', enName: 'Urticaria' });
    expect(applyTargets.get(adr!.id)).toEqual({ term: '두드러기', code: '10012401', rowIdx: 0 });
    const legacy = rows.find((row) => row.originalMissing);
    expect(legacy).toMatchObject({ original: '원문 확인 필요', code: '10000099', status: 'needs-check' });
    expect(legacy?.koName).toBeUndefined();
    expect(applyTargets.get(legacy!.id)).toEqual({ term: '레거시용어', code: '10000099' });
    const nonAdr = rows.filter((row) => row.role !== 'adverse_reaction');
    expect(nonAdr.every((row) => !applyTargets.has(row.id))).toBe(true);
  });

  test('table and list copy include only confirmed Korean-code values and never originals', async () => {
    const cur = caseWith({ meddra: [] });
    const { rows } = await buildReviewMeddraRows({
      curCase: cur,
      descriptors: collectReviewMeddraDescriptors(cur),
      search: likeSearcher(DB),
      status: STATUS,
    });
    const table = buildMeddraTableCopy(rows);
    expect(table.text).toContain('진단명\t\t고혈압 (10020772)\tHypertension');
    expect(table.text).toContain('의심약 투여목적\t가상약 A 10mg PO\t고혈압 (10020772)\tHypertension');
    expect(table.text).toContain('병용약 투여목적\t가상약 B 5mg PO\t당뇨병 (10012601)\tDiabetes mellitus');
    expect(table.text).not.toContain('고혈압, 당뇨병');
    expect(table.text).not.toContain('과거력:');
    const list = buildMeddraListCopy(rows.filter((row) => row.role === 'diagnosis'));
    expect(list.text).toBe('고혈압 (10020772)\n당뇨병 (10012601)');
  });

  test('web fallback without dictionary keeps stored codes and marks unresolved fields as 사전 미연결', () => {
    const cur = caseWith();
    const { rows, applyTargets } = buildReviewMeddraRowsWithoutDictionary(cur);
    expect(rows.find((row) => row.role === 'adverse_reaction' && row.original === '두드러기')).toMatchObject({
      code: '10012401',
      status: 'needs-check',
      note: 'MedDRA 사전 미연결',
    });
    expect(rows.find((row) => row.role === 'diagnosis' && row.original === '고혈압')).toMatchObject({
      status: 'unmatched',
      note: 'MedDRA 사전 미연결',
    });
    expect(applyTargets.size).toBeGreaterThan(0);
  });
});

describe('review MedDRA extraction from body / raw EMR evidence', () => {
  const rawTermsFor = (cur: AdrCase) => {
    const history = spanFor(cur, '과거력: 고혈압으로 약물 복용 중.');
    const family = spanFor(cur, '가족력: 당뇨병.');
    const suspected = spanFor(cur, 'R/O 위염.');
    const indicationA = spanFor(cur, '가상약 A는 고혈압 치료 목적으로 투여.');
    const indicationB = spanFor(cur, '가상약 B는 위염 목적으로 투여.');
    const rash = spanFor(cur, '발진 발생.');
    return [
      { ...history, role: 'history', decision: 'lookup', queries: ['고혈압'] },
      { ...family, role: 'history', decision: 'exclude', queries: ['당뇨병'] },
      { ...suspected, role: 'diagnosis', decision: 'defer', queries: ['위염'], note: '의증' },
      {
        ...indicationA,
        role: 'indication',
        decision: 'lookup',
        targetDrug: '가상약 A',
        queries: ['고혈압 10099999'],
      },
      { ...indicationB, role: 'indication', decision: 'lookup', targetDrug: '가상약 B', queries: ['위염'] },
      { ...rash, role: 'adverse_reaction', decision: 'lookup', queries: ['발진'] },
      { spanId: history.spanId, quote: '존재하지 않는 인용', role: 'history', decision: 'lookup', queries: ['고혈압'] },
    ];
  };

  test('validates span IDs and quotes, defers suspected items, drops family history and resolves indications', async () => {
    const cur = caseWith();
    const result = await resolveReviewMeddraExtraction({
      curCase: cur,
      rawTerms: rawTermsFor(cur),
      search: likeSearcher(DB),
      segments: buildMeddraReviewSources(cur).segments,
    });
    expect(result.rejectedCount).toBe(1);
    const history = result.terms.find((term) => term.role === 'history');
    expect(history).toMatchObject({
      original: '과거력: 고혈압으로 약물 복용 중.',
      code: '10020772',
      koName: '고혈압',
      status: 'confirmed',
    });
    expect(result.terms.some((term) => term.original.includes('가족력'))).toBe(false);
    const deferred = result.terms.find((term) => term.original === 'R/O 위염.');
    expect(deferred).toMatchObject({ decision: 'defer', status: 'needs-check', code: '10003050' });
    const indicationA = result.terms.find((term) => term.role === 'indication' && term.targetDrug === '가상약 A');
    expect(indicationA).toMatchObject({ code: '10020772', original: '가상약 A는 고혈압 치료 목적으로 투여.' });
    expect(indicationA?.queries).toEqual(['고혈압']);
    expect(result.terms.some((term) => term.queries?.some((query) => /\d{8}/.test(query)))).toBe(false);
    const rash = result.terms.find((term) => term.role === 'adverse_reaction');
    expect(rash).toMatchObject({ original: '발진 발생.', code: '10000004', koName: '발진' });

    const withStored = { ...cur, meddraReviewTerms: result.terms };
    const { rows, applyTargets } = await buildReviewMeddraRows({
      curCase: withStored,
      descriptors: collectReviewMeddraDescriptors(withStored),
      search: likeSearcher(DB),
      status: STATUS,
    });
    expect(rows.find((row) => row.original === '과거력: 고혈압으로 약물 복용 중.')).toMatchObject({
      role: 'history',
      code: '10020772',
      status: 'confirmed',
    });
    expect(rows.some((row) => row.original.includes('가족력'))).toBe(false);
    expect(rows.find((row) => row.original === '가상약 A는 고혈압 치료 목적으로 투여.')).toMatchObject({
      role: 'suspect_indication',
      targetDrug: '가상약 A 10mg PO',
      code: '10020772',
    });
    expect(rows.find((row) => row.original === '가상약 B는 위염 목적으로 투여.')).toMatchObject({
      role: 'concom_indication',
      targetDrug: '가상약 B 5mg PO',
      code: '10003050',
    });
    const bodyRash = rows.find((row) => row.original === '발진 발생.');
    expect(bodyRash).toMatchObject({ role: 'adverse_reaction', code: '10000004', status: 'confirmed' });
    expect(applyTargets.has(bodyRash!.id)).toBe(false);
    expect(rows.find((row) => row.original === 'R/O 위염.')).toMatchObject({ status: 'needs-check' });
  });

  test('dedupes only identical evidence/target/role/code and keeps different originals/roles', async () => {
    const cur = caseWith();
    const extracted = await resolveReviewMeddraExtraction({
      curCase: cur,
      rawTerms: rawTermsFor(cur),
      search: likeSearcher(DB),
      segments: buildMeddraReviewSources(cur).segments,
    });
    const duplicateHistory = extracted.terms.find((term) => term.role === 'history')!;
    const stored = { ...cur, meddraReviewTerms: [...extracted.terms, { ...duplicateHistory }] };
    const { rows } = await buildReviewMeddraRows({
      curCase: stored,
      descriptors: collectReviewMeddraDescriptors(stored),
      search: likeSearcher(DB),
      status: STATUS,
    });
    const sameHistory = rows.filter((row) => row.original === duplicateHistory.original);
    expect(sameHistory).toHaveLength(1);
    // 같은 코드라도 진단 필드 원문과 과거력 원문은 서로 다른 행으로 남는다.
    const hypertensionCode = rows.filter((row) => row.code === '10020772');
    expect(hypertensionCode.some((row) => row.original === '고혈압' && row.role === 'diagnosis')).toBe(true);
    expect(hypertensionCode.some((row) => row.original === '고혈압' && row.role === 'suspect_indication')).toBe(true);
    expect(hypertensionCode.some((row) => row.original.includes('과거력') && row.role === 'history')).toBe(true);
  });

  test('edit/delete/reorder/reopen keeps evidence-code pairing current and drops stale rows', async () => {
    const cur = caseWith();
    const extracted = await resolveReviewMeddraExtraction({
      curCase: cur,
      rawTerms: rawTermsFor(cur),
      search: likeSearcher(DB),
      segments: buildMeddraReviewSources(cur).segments,
    });
    const base = { ...cur, meddraReviewTerms: extracted.terms };
    const build = (caseValue: AdrCase) => buildReviewMeddraRows({
      curCase: caseValue,
      descriptors: collectReviewMeddraDescriptors(caseValue),
      search: likeSearcher(DB),
      status: STATUS,
    });

    // 원문 근거가 바뀌면 추출 행이 사라지고 진단 필드 수정 시 이전 코드가 남지 않는다.
    const editedDetail = base.detail.replace('과거력: 고혈압으로 약물 복용 중.', '과거력: 위염으로 약물 복용 중.');
    const editedDx = { ...base, detail: editedDetail, rawEmr: editedDetail, dx: '심부전' };
    const afterEdit = await build(editedDx);
    expect(afterEdit.rows.some((row) => row.original.includes('과거력: 고혈압'))).toBe(false);
    expect(afterEdit.rows.some((row) => row.original === '고혈압' && row.role === 'diagnosis')).toBe(false);
    expect(afterEdit.rows.find((row) => row.original === '심부전' && row.role === 'diagnosis')).toMatchObject({
      code: '10000003',
      koName: '심부전',
    });

    // 투여목적 필드 수정 시 해당 행과 코드가 새 값으로 바뀐다.
    const editedIndication = {
      ...base,
      suspectRows: base.suspectRows.map((row) => ({ ...row, indication: '심부전' })),
    };
    const afterIndicationEdit = await build(editedIndication);
    expect(afterIndicationEdit.rows.some((row) => row.role === 'suspect_indication' && row.original === '고혈압')).toBe(false);
    expect(afterIndicationEdit.rows.find((row) => row.role === 'suspect_indication' && row.original === '심부전')).toMatchObject({
      code: '10000003',
      targetDrug: '가상약 A 10mg PO',
    });

    // 약물 행 삭제 시 그 약물의 투여목적 행이 남지 않는다.
    const deletedConcom = { ...base, concomRows: [] };
    const afterDelete = await build(deletedConcom);
    expect(afterDelete.rows.some((row) => row.targetDrug === '가상약 B 5mg PO')).toBe(false);
    expect(afterDelete.rows.some((row) => row.original === '가상약 B는 위염 목적으로 투여.')).toBe(false);
    expect(afterDelete.rows.some((row) => row.targetDrug === '가상약 A 10mg PO' && row.role === 'suspect_indication')).toBe(true);

    // 약물 행 순서·역할 변경을 따라 대상 약물과 역할이 유지된다.
    const movedToConcom = {
      ...base,
      suspectRows: [],
      concomRows: [
        ...base.concomRows,
        {
          drug: base.suspectRows[0].drug, kpicQuery: base.suspectRows[0].kpicQuery,
          dose: base.suspectRows[0].dose, doseNote: base.suspectRows[0].doseNote,
          freq: base.suspectRows[0].freq, interval: base.suspectRows[0].interval,
          startDate: base.suspectRows[0].startDate, endDate: base.suspectRows[0].endDate,
          indication: base.suspectRows[0].indication, meddraCode: base.suspectRows[0].meddraCode,
          action: base.suspectRows[0].action, note: '',
        },
      ],
    };
    const afterMove = await build(movedToConcom);
    const movedRow = afterMove.rows.find((row) => row.original === '가상약 A는 고혈압 치료 목적으로 투여.');
    expect(movedRow).toMatchObject({ role: 'concom_indication', targetDrug: '가상약 A 10mg PO' });

    // 저장 후 재열기(JSON 직렬화)에서도 같은 근거와 코드가 유지된다.
    const reopened = JSON.parse(JSON.stringify(base)) as AdrCase;
    const afterReopen = await build(reopened);
    expect(afterReopen.rows.find((row) => row.original.includes('과거력: 고혈압'))?.code).toBe('10020772');
    expect(afterReopen.rows.find((row) => row.original === '가상약 A는 고혈압 치료 목적으로 투여.')?.code).toBe('10020772');
  });

  test('parses meddraTerms from review reply JSON and prompts include source span IDs for short and long reviews', () => {
    const parsed = parseReviewMeddraTermsFromReply(
      '요약\n```adr-update\n{"title":"t","meddraTerms":[{"spanId":"S0001","quote":"고혈압","role":"history","decision":"lookup","queries":["고혈압"]}]}\n```',
    );
    expect(parsed).toEqual([
      { spanId: 'S0001', quote: '고혈압', role: 'history', decision: 'lookup', queries: ['고혈압'] },
    ]);
    expect(parseReviewMeddraTermsFromReply('```adr-update\n{"title":"t"}\n```')).toBeNull();

    const cur = caseWith({
      originalDetail: '원본 과거력: 천식.',
      detail: '정리본에는 과거력이 빠졌습니다.',
    });
    const reviewPrompt = buildReportSystemPrompt({
      history: '',
      scope: 'review',
      reportConfig: DEFAULT_REPORT_CONFIG,
      userRefs: [],
      pathBCases: [],
      curCase: cur,
    });
    expect(reviewPrompt).toContain('[S0001] 정리본에는 과거력이 빠졌습니다.');
    expect(reviewPrompt).toContain('원본 과거력: 천식.');
    expect(reviewPrompt).toContain('meddraTerms');
    expect(reviewPrompt).toContain('원본 과거력: 천식.');
    const editPrompt = buildReportSystemPrompt({
      history: '',
      scope: 'edit',
      reportConfig: DEFAULT_REPORT_CONFIG,
      userRefs: [],
      pathBCases: [],
      curCase: cur,
    });
    expect(editPrompt).not.toContain('meddraTerms');

    const stepAPrompt = buildStepAPrompt({
      spans: [{
        spanId: 'S0001', sourceId: 'src', rawExcerpt: '과거력: 고혈압', charStart: 0, charEnd: 8,
        kind: 'line', headingPath: [], order: 0,
      } as never],
      annotations: [],
    });
    expect(stepAPrompt).toContain('meddraTerms');
    expect(stepAPrompt).toContain('"meddraTerms":[]');
  });
});
