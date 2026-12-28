import { describe, expect, test, vi } from 'vitest';
import { type MeddraSearchHit } from '../services/tauri/meddra';
import { createBlankCase } from '../data/seedCases';

import type { AdrCase } from '../types/adr';
import { applyStructuredProposal } from '../domain/adrUpdate';
import {
  enrichCaseMeddra,
  lookupMeddraForTerms,
  lookupMeddraItemForChat,
  pickAutoMeddraHit,
  resolveLocalMeddraChat,
} from '../workspace/meddraLookup';
import { buildMeddraPromptContext } from '../workspace/meddraPromptContext';
import { formatBilingualMeddraLlt } from '../workspace/meddraFormat';

const hits = [
  { code: '10028813', term: '구역', ptCode: '10028813', currency: 'Y', lang: 'ko' },
  { code: '10012401', term: '두드러기', ptCode: '10012401', currency: 'Y', lang: 'ko' },
  { code: '10040992', term: '발진', ptCode: '10040992', currency: 'Y', lang: 'ko' },
];

/** SQLite `WHERE term LIKE '%query%'`와 같은 부분 일치 동작을 모사한다. */
function likeSearcher(rows: MeddraSearchHit[]) {
  return async (query: string) =>
    rows.filter((row) => row.term.toLowerCase().includes(query.toLowerCase()));
}

function caseWith(over: Partial<AdrCase>): AdrCase {
  return { ...createBlankCase(), id: 'meddra_synth', isBlank: false, ...over };
}

describe('로컬 MedDRA 자동 매핑', () => {
  test('정확 일치와 이상반응명 안의 표준 용어를 우선 채택한다', () => {
    expect(pickAutoMeddraHit('두드러기', hits)).toEqual({ term: '두드러기', code: '10012401' });
    expect(pickAutoMeddraHit('전신 두드러기', hits)).toEqual({ term: '두드러기', code: '10012401' });
  });

  test('무관한 용어로 잘못 매핑하지 않는다', () => {
    // '구역'이 '역설적 반응' 안에 있지 않으므로 매핑하지 않는다.
    expect(pickAutoMeddraHit('역설적 반응', hits)).toBeNull();
    expect(pickAutoMeddraHit('저산소증', hits)).toBeNull();
  });

  test('비어 있는 행만 채우고 기존 코드와 사례 목록은 보존한다', () => {
    const c = caseWith({
      adrRows: [
        { term: '두드러기', meddra: '', startDate: '', endDate: '', timeNote: '', outcome: '', sae: '', action: '' },
        { term: '구역', meddra: '99999999', startDate: '', endDate: '', timeNote: '', outcome: '', sae: '', action: '' },
      ],
    });
    const map = new Map([
      ['두드러기', { term: '두드러기', code: '10012401' }],
      ['구역', { term: '구역', code: '10028813' }],
    ]);
    const enriched = enrichCaseMeddra(c, map);
    expect(enriched.adrRows[0].meddra).toBe('10012401');
    expect(enriched.adrRows[1].meddra).toBe('99999999');
    expect(enriched.meddra).toEqual([{ ko: '두드러기', en: '두드러기', code: '10012401', source: 'auto' }]);
  });

  test('웹 미리보기(Tauri 아님)에서는 조회가 안전하게 no-op 된다', async () => {
    const map = await lookupMeddraForTerms(['두드러기', '구역']);
    expect(map.size).toBe(0);
  });

  test('괄호·수식어가 붙은 용어도 핵심 후보어 2차 조회로 매칭한다', async () => {
    const rows: MeddraSearchHit[] = [
      { code: '10012401', term: '두드러기', ptCode: '10012401', currency: 'Y', lang: 'ko' },
      { code: '10019211', term: '두통', ptCode: '10019211', currency: 'Y', lang: 'ko' },
    ];
    const map = await lookupMeddraForTerms(
      ['전신 두드러기', '두통 (headache)', '역설적 반응'],
      undefined,
      likeSearcher(rows),
    );
    expect(map.get('전신 두드러기')).toEqual({ term: '두드러기', code: '10012401' });
    expect(map.get('두통 (headache)')).toEqual({ term: '두통', code: '10019211' });
    // 후보어 2차 조회로도 정방향 포함 관계가 없으면 매핑하지 않는다.
    expect(map.has('역설적 반응')).toBe(false);
  });

  test('ADR 제안 적용 시 이상반응 행과 사례 MedDRA 목록을 함께 채운다', () => {
    const c = caseWith({ adrRows: [], meddra: [] });
    const row = {
      term: '두드러기', meddra: '10012401', startDate: '', endDate: '',
      timeNote: '', outcome: '', sae: '', action: '',
    };
    const proposal = {
      id: 'sp_adr_synthetic',
      kind: 'adr' as const,
      label: '2. 이상반응 표 (1건)',
      summary: '두드러기',
      payload: { adrRows: [row] },
      applied: false,
    };
    const applied = applyStructuredProposal(c, proposal);
    expect(applied.adrRows[0].meddra).toBe('10012401');
    expect(applied.meddra).toEqual([{ ko: '두드러기', en: '두드러기', code: '10012401', source: 'auto' }]);

    const alreadyTagged = caseWith({
      adrRows: [],
      meddra: [{ ko: '두드러기', en: '두드러기', code: '10012401', source: 'auto' }],
    });
    expect(applyStructuredProposal(alreadyTagged, proposal).meddra).toHaveLength(1);
  });

  test('공식 MedDRA 한·영 표기 차이와 공백 차이를 보완하고 한국어 표시명을 우선 사용한다', async () => {
    const officialRows: MeddraSearchHit[] = [
      { code: '10013573', term: '어지러움', ptCode: '', currency: 'Y', lang: 'ko' },
      { code: '10033557', term: '두근거림', ptCode: '', currency: 'Y', lang: 'ko' },
      { code: '10005470', term: '혈액 크레아틴 인산 활성 효소 증가', ptCode: '', currency: 'Y', lang: 'ko' },
      { code: '10029354', term: 'Neutropenia', ptCode: '', currency: 'Y', lang: 'en' },
      { code: '10029354', term: '중성구 감소증', ptCode: '', currency: 'Y', lang: 'ko' },
    ];
    const searchWithCode = async (query: string) =>
      officialRows.filter(
        (row) => row.term.toLowerCase().includes(query.toLowerCase()) || row.code === query,
      );
    const map = await lookupMeddraForTerms(
      ['어지럼증', '심계항진', '무증상 혈중 크레아틴키나아제 상승', '호중구감소증', '역설적 반응'],
      undefined,
      searchWithCode,
    );
    expect(map.get('어지럼증')).toEqual({ term: '어지러움', code: '10013573' });
    expect(map.get('심계항진')).toEqual({ term: '두근거림', code: '10033557' });
    expect(map.get('무증상 혈중 크레아틴키나아제 상승')).toEqual({
      term: '혈액 크레아틴 인산 활성 효소 증가',
      code: '10005470',
    });
    expect(map.get('호중구감소증')).toEqual({ term: '중성구 감소증', code: '10029354' });
    expect(map.get('역설적 반응')).toBeUndefined();

    // 동일 코드의 영문 LLT만 먼저 매칭되어도 한국어 LLT를 우선 사용한다.
    const enFirstRows: MeddraSearchHit[] = [
      { code: '10029354', term: 'Neutropenia', ptCode: '', currency: 'Y', lang: 'en' },
      { code: '10029354', term: '중성구 감소증', ptCode: '', currency: 'Y', lang: 'ko' },
      { code: '10011267', term: 'CPK 증가', ptCode: '', currency: 'Y', lang: 'ko' },
    ];
    const enFirstSearch = async (query: string) =>
      enFirstRows.filter(
        (row) => row.term.toLowerCase().includes(query.toLowerCase()) || row.code === query,
      );
    const extraMap = await lookupMeddraForTerms(['Neutropenia', 'CK 상승'], undefined, enFirstSearch);
    expect(extraMap.get('Neutropenia')).toEqual({ term: '중성구 감소증', code: '10029354' });
    expect(extraMap.get('CK 상승')).toEqual({ term: 'CPK 증가', code: '10011267' });
  });

  test('부정된 증상은 자동 매칭하지 않고 한국어 공백 변형 후보는 유지한다', async () => {
    const koOnlyRows: MeddraSearchHit[] = [
      { code: '10037844', term: '발진', ptCode: '', currency: 'Y', lang: 'ko' },
      { code: '10029354', term: '중성구 감소증', ptCode: '', currency: 'Y', lang: 'ko' },
    ];
    const searchKoOnly = async (query: string) =>
      koOnlyRows.filter((row) => row.term.includes(query) || row.code === query);
    const map = await lookupMeddraForTerms(
      ['발진 없는 소양감', '중성구감소증'],
      undefined,
      searchKoOnly,
    );
    expect(map.get('발진 없는 소양감')).toBeUndefined();
    expect(map.get('중성구감소증')).toEqual({ term: '중성구 감소증', code: '10029354' });
  });
});

describe('채팅 로컬 MedDRA 조회', () => {
  const officialRows: MeddraSearchHit[] = [
    { code: '10020772', term: 'Hypertension', ptCode: '10020772', currency: 'Y', lang: 'en' },
    { code: '10020772', term: '고혈압', ptCode: '10020772', currency: 'Y', lang: 'ko' },
    { code: '10020870', term: 'Hypertriglyceridaemia', ptCode: '10020870', currency: 'Y', lang: 'en' },
    { code: '10020870', term: '고중성지방혈증', ptCode: '10020870', currency: 'Y', lang: 'ko' },
    { code: '10013954', term: 'Dyslipidaemia', ptCode: '10013954', currency: 'Y', lang: 'en' },
    { code: '10013954', term: '이상지질혈증', ptCode: '10013954', currency: 'Y', lang: 'ko' },
    { code: '10019675', term: 'Hepatic steatosis', ptCode: '10019675', currency: 'Y', lang: 'en' },
    { code: '10019675', term: '지방간', ptCode: '10019675', currency: 'Y', lang: 'ko' },
    { code: '10012601', term: 'Diabetes mellitus', ptCode: '10012601', currency: 'Y', lang: 'en' },
    { code: '10012601', term: '당뇨병', ptCode: '10012601', currency: 'Y', lang: 'ko' },
    { code: '10003212', term: 'Arteriosclerosis coronary artery', ptCode: '10003212', currency: 'Y', lang: 'en' },
    { code: '10003212', term: '관상동맥 동맥경화증', ptCode: '10003212', currency: 'Y', lang: 'ko' },
    { code: '10007668', term: 'Carotid arteriosclerosis', ptCode: '10007668', currency: 'Y', lang: 'en' },
    { code: '10007668', term: '경동맥 동맥경화증', ptCode: '10007668', currency: 'Y', lang: 'ko' },
    { code: '10030124', term: 'Oedema peripheral', ptCode: '10030124', currency: 'Y', lang: 'en' },
    { code: '10030124', term: '말초 부종', ptCode: '10030124', currency: 'Y', lang: 'ko' },
  ];

  const searchOfficial = async (query: string) => {
    const q = query.trim().toLowerCase();
    return officialRows.filter((row) => row.term.toLowerCase().includes(q) || row.code === q);
  };

  test('약어·영국식 철자·오탈자·임상 경과 수식어가 섞인 8개 목록을 로컬 DB로 조회한다', async () => {
    const prompt = [
      '다음 항목들의 메드라 코드 알려줘',
      '1. HTN',
      '2. Hyper TG',
      '3. Dyslpidemia',
      '4. Severe fatty liver',
      '5. DM',
      '6. Coronary atherosclerosis',
      '7. Carotid atherosclerosis',
      '8. ezefeno 투여 중단 후에도 지속되는 다리 부종',
    ].join('\n');

    const res = await resolveLocalMeddraChat(prompt, caseWith({}), {
      getStatus: async () => ({ koCount: 72000, enCount: 72000, totalCount: 144000 }),
      search: searchOfficial,
    });

    expect(res.meta).toBe('로컬 MedDRA 조회');
    expect(res.reply).toContain('10020772');
    expect(res.reply).toContain('10020870');
    expect(res.reply).toContain('10013954');
    expect(res.reply).toContain('10019675');
    expect(res.reply).toContain('10012601');
    expect(res.reply).toContain('10003212');
    expect(res.reply).toContain('10007668');
    expect(res.reply).toContain('10030124');
    expect(res.reply).toContain('보고서 본문과 표는 수정하지 않았습니다');
  });

  test('로컬 DB가 비어 있으면 임포트 안내를 반환한다', async () => {
    const res = await resolveLocalMeddraChat('HTN 메드라 코드 알려줘', caseWith({}), {
      getStatus: async () => ({ koCount: 0, enCount: 0, totalCount: 0 }),
      search: searchOfficial,
    });

    expect(res.meta).toBe('로컬 MedDRA 미임포트');
    expect(res.reply).toContain('llt.asc');
  });

  test('보고서 기준 질의는 현재 사례의 이상반응 행에서 용어를 가져오고 비교 질문용 컨텍스트를 만든다', async () => {
    const cur = caseWith({
      adrRows: [
        { term: '다리 부종', meddra: '', startDate: '', endDate: '', timeNote: '', outcome: '', sae: '', action: '' },
      ],
    });
    const res = await resolveLocalMeddraChat('이 보고서 이상반응 메드라 코드 알려줘', cur, {
      getStatus: async () => ({ koCount: 100, enCount: 100, totalCount: 200 }),
      search: searchOfficial,
    });
    expect(res.reply).toContain('10030124');

    const context = await buildMeddraPromptContext(
      '다리 부종과 말초 부종 중 어떤 MedDRA 용어가 더 적절해?',
      cur,
      undefined,
      {
        getStatus: async () => ({ koCount: 100, enCount: 100, totalCount: 200 }),
        search: searchOfficial,
      },
    );
    expect(context).toContain('[로컬 MedDRA DB 조회 결과');
    expect(context).toContain('10030124');
  });

  test('#1/#4. . 목록과 번호 없는 하위 줄을 모두 추출하고 한국어 전용 DB에서 임상 약어와 Stage-2 해석을 검증한다', async () => {
    const cur = caseWith({});
    const koOnlyRows: MeddraSearchHit[] = [
      { code: '10014625', term: '뇌염', ptCode: '10014625', currency: 'Y', lang: 'ko' },
      { code: '10010952', term: '만성 폐쇄성 폐질환', ptCode: '10010952', currency: 'Y', lang: 'ko' },
      { code: '10013950', term: '연하 곤란', ptCode: '10013950', currency: 'Y', lang: 'ko' },
      { code: '10047661', term: '성대 마비', ptCode: '10047661', currency: 'Y', lang: 'ko' },
      { code: '10020772', term: '고혈압', ptCode: '10020772', currency: 'Y', lang: 'ko' },
      { code: '10013954', term: '이상지질혈증', ptCode: '10013954', currency: 'Y', lang: 'ko' },
      { code: '10025008', term: '요추 추간판 변성', ptCode: '10025008', currency: 'Y', lang: 'ko' },
      { code: '10037779', term: '신경근병증', ptCode: '10037779', currency: 'Y', lang: 'ko' },
      { code: '10033661', term: '범혈구 감소증', ptCode: '10033661', currency: 'Y', lang: 'ko' },
    ];
    const searchKoOnly = async (query: string) => {
      const compactQ = query.replace(/\s+/g, '').toLowerCase();
      return koOnlyRows.filter((row) => {
        const lowerTerm = row.term.toLowerCase();
        const compactTerm = lowerTerm.replace(/\s+/g, '');
        return lowerTerm.includes(query.toLowerCase()) || compactTerm.includes(compactQ);
      });
    };
    const prompt = [
      '아래 진단 목록 메드라 코드 알려줘',
      '#1. Encephalitis',
      'pancytopenia',
      '#2. COPD',
      '#3. dysphagia',
      '#4. . LDDD, R/O Lt L5 radiculopathy (23년 본원 OS. f/u loss)',
      '#5. Rt VF palsy (본원 OL)',
      '#6. HTN',
      '#7. DL',
    ].join('\n');

    const expandCalls: string[][] = [];
    const expandSpy = async (items: { input: string }[]) => {
      expandCalls.push(items.map((item) => item.input));
      expect(items.some((item) => item.input === 'pancytopenia')).toBe(true);
      expect(
        items.some((item) => item.input.startsWith('LDDD, R/O Lt L5 radiculopathy')),
      ).toBe(true);
      expect(items.some((item) => item.input === 'Encephalitis')).toBe(false);
      expect(items.some((item) => item.input === 'Rt VF palsy (본원 OL)')).toBe(false);
      return [
        {
          input: 'pancytopenia',
          concepts: [{ label: '범혈구감소증', queries: ['범혈구감소증'] }],
        },
        {
          input: 'LDDD, R/O Lt L5 radiculopathy (23년 본원 OS. f/u loss)',
          concepts: [
            { label: '요추 추간판 변성', queries: ['요추 추간판 변성'] },
            { label: '신경근병증', queries: ['신경근병증'] },
          ],
        },
      ];
    };

    const action = await resolveLocalMeddraChat(prompt, cur, {
      getStatus: async () => ({ koCount: 90099, enCount: 0, totalCount: 90099 }),
      search: searchKoOnly,
      expandUnmatchedWithAi: expandSpy,
    });

    expect(expandCalls).toHaveLength(1);
    expect(action.meta).toBe('로컬 MedDRA 조회 · AI 용어 해석');
    expect(action.reply).toContain('| Encephalitis | 뇌염 (10014625) | 영문명 미등록 |');
    expect(action.reply).not.toContain('**#1.');
    expect(action.reply).not.toContain('**#4.');
    expect(action.reply).toContain('10014625');
    expect(action.reply).toContain('10010952');
    expect(action.reply).toContain('10013950');
    expect(action.reply).toContain('10047661');
    expect(action.reply).toContain('10020772');
    expect(action.reply).toContain('10013954');
    expect(action.reply).toContain('10025008');
    expect(action.reply).toContain('10037779');
    expect(action.reply).toContain('10033661');
    expect(action.reply).toContain('| pancytopenia | 범혈구 감소증 (10033661) | 영문명 미등록 |');
  });

  test('typo ties present every distinct code in a stable order without AI expansion', async () => {
    const rows: MeddraSearchHit[] = [
      { code: '10000001', term: 'abcdeff', ptCode: '10000001', currency: 'Y', lang: 'en' },
      { code: '10000002', term: 'abcdegg', ptCode: '10000002', currency: 'Y', lang: 'en' },
    ];
    const searcher = (source: MeddraSearchHit[]) => async (query: string) =>
      source.filter(
        (row) => row.term.toLowerCase().includes(query.toLowerCase()) || row.code === query,
      );

    const first = await lookupMeddraItemForChat('abcdefg', searcher(rows));
    expect(first.exact).toBeUndefined();
    expect(first.ambiguousCandidates).toBe(true);
    expect(first.candidates.map((candidate) => candidate.code)).toEqual([
      '10000001',
      '10000002',
    ]);

    const reversed = await lookupMeddraItemForChat('abcdefg', searcher([...rows].reverse()));
    expect(reversed.candidates.map((candidate) => candidate.code)).toEqual([
      '10000001',
      '10000002',
    ]);

    const expand = vi.fn();
    const action = await resolveLocalMeddraChat('abcdefg', caseWith({}), {
      getStatus: async () => ({ koCount: 2, enCount: 0, totalCount: 2 }),
      search: searcher(rows),
      terms: ['abcdefg'],
      fromCurrentCase: false,
      expandUnmatchedWithAi: expand,
    });
    expect(expand).not.toHaveBeenCalled();
    expect(action.meta).toBe('로컬 MedDRA 조회');
    expect(action.reply).toContain('10000001');
    expect(action.reply).toContain('10000002');
  });

  test('Stage-2 AI 확장이 실패해도 Stage-1 로컬 조회 결과는 유지된다', async () => {
    const cur = caseWith({});
    const rows: MeddraSearchHit[] = [
      { code: '10020772', term: '고혈압', ptCode: '10020772', currency: 'Y', lang: 'ko' },
    ];
    const action = await resolveLocalMeddraChat('1. HTN\n2. Unknown rare syndrome', cur, {
      getStatus: async () => ({ koCount: 90099, enCount: 0, totalCount: 90099 }),
      search: async (q) => rows.filter((r) => r.term.includes(q)),
      expandUnmatchedWithAi: async () => {
        throw new Error('offline');
      },
    });
    expect(action.meta).toBe('로컬 MedDRA 조회');
    expect(action.reply).toContain('10020772');
    expect(action.reply).toContain('로컬 DB 일치 항목 없음');
  });
});

describe('MedDRA follow-up lookup arguments', () => {
  const rows: MeddraSearchHit[] = [
    { code: '10028813', term: '구역', ptCode: '10028813', currency: 'Y', lang: 'ko' },
    { code: '10033795', term: '오심', ptCode: '10033795', currency: 'Y', lang: 'ko' },
  ];
  const status = { koCount: 2, enCount: 0, totalCount: 2 };

  test('passes the new follow-up term itself to the existing searcher', async () => {
    const calls: string[] = [];
    const search = async (query: string) => {
      calls.push(query);
      return rows.filter((row) => row.term.includes(query) || row.code === query);
    };
    const first = await resolveLocalMeddraChat('오심은?', caseWith({}), {
      getStatus: async () => status,
      search,
      terms: ['오심'],
      fromCurrentCase: false,
    });
    expect(calls[0]).toBe('오심');
    expect(first.meddra).toMatchObject({
      outcome: 'matched',
      terms: ['오심'],
      items: [{ input: '오심', matched: true }],
    });

    const secondCalls: string[] = [];
    const second = await resolveLocalMeddraChat('구역 찾아봐', caseWith({}), {
      getStatus: async () => status,
      search: async (query: string) => {
        secondCalls.push(query);
        return rows.filter((row) => row.term.includes(query) || row.code === query);
      },
      terms: ['구역'],
      fromCurrentCase: false,
    });
    expect(secondCalls[0]).toBe('구역');
    expect(second.meddra).toMatchObject({ outcome: 'matched', terms: ['구역'] });
  });

  test('records no-match and no-index outcomes for the failure explanation', async () => {
    const noMatch = await resolveLocalMeddraChat('없는용어 찾아봐', caseWith({}), {
      getStatus: async () => status,
      search: async () => [],
      terms: ['없는용어'],
      fromCurrentCase: false,
    });
    expect(noMatch.meddra).toMatchObject({ outcome: 'no-match', terms: ['없는용어'] });

    const noIndex = await resolveLocalMeddraChat('오심은?', caseWith({}), {
      getStatus: async () => ({ koCount: 0, enCount: 0, totalCount: 0 }),
      search: async () => [],
      terms: ['오심'],
    });
    expect(noIndex.meddra).toMatchObject({ outcome: 'no-index' });
  });

  test('separates a no-term guidance response from a searched zero-result response', async () => {
    const calls: string[] = [];
    const search = async (query: string) => {
      calls.push(query);
      return [];
    };
    // DB는 연결됐지만 검색어가 없으면 안내만 하고 조회기는 호출하지 않는다.
    const noTerms = await resolveLocalMeddraChat('메드라 코드 알려줘', caseWith({}), {
      getStatus: async () => status,
      search,
      terms: [],
      fromCurrentCase: false,
    });
    expect(noTerms.meddra).toMatchObject({ outcome: 'no-terms', terms: [] });
    expect(calls).toHaveLength(0);

    // 실제 검색을 한 번 실행했지만 0건이면 no-match로 기록한다.
    const searched = await resolveLocalMeddraChat('없는용어 찾아봐', caseWith({}), {
      getStatus: async () => status,
      search,
      terms: ['없는용어'],
      fromCurrentCase: false,
    });
    expect(searched.meddra).toMatchObject({ outcome: 'no-match', terms: ['없는용어'] });
    expect(calls).toEqual(['없는용어']);
  });

  test('formats LLT as 한글 (코드) | 영문, recommends alternative candidates, and verifies 8-digit codes directly', async () => {
    expect(
      formatBilingualMeddraLlt({
        code: '10023084',
        ptCode: '10037087',
        koTerm: '가려움',
        enTerm: 'Itching',
        primaryTerm: '가려움',
      }),
    ).toBe('가려움 (10023084) | Itching');
    expect(
      formatBilingualMeddraLlt({ code: '10023084', ptCode: '10037087', koTerm: '가려움', primaryTerm: '가려움' }),
    ).toBe('가려움 (10023084)');
    expect(
      formatBilingualMeddraLlt({ code: '10023084', ptCode: '10037087', enTerm: 'Itching', primaryTerm: 'Itching' }),
    ).toBe('Itching (10023084)');

    const dbRows: MeddraSearchHit[] = [
      { code: '10018473', term: '당뇨', ptCode: '10018473', currency: 'Y', lang: 'ko' },
      { code: '10018473', term: 'Glycosuria', ptCode: '10018473', currency: 'Y', lang: 'en' },
      { code: '10012601', term: '당뇨병', ptCode: '10012601', currency: 'Y', lang: 'ko' },
      { code: '10012601', term: 'Diabetes mellitus', ptCode: '10012601', currency: 'Y', lang: 'en' },
      { code: '10045242', term: '제2형 당뇨병', ptCode: '10045242', currency: 'Y', lang: 'ko' },
      { code: '10045242', term: 'Type 2 diabetes mellitus', ptCode: '10045242', currency: 'Y', lang: 'en' },
      { code: '10037087', term: '소양감', ptCode: '10037087', currency: 'Y', lang: 'ko' },
      { code: '10037087', term: 'Pruritus', ptCode: '10037087', currency: 'Y', lang: 'en' },
      { code: '10023084', term: '가려움', ptCode: '10037087', currency: 'Y', lang: 'ko' },
      { code: '10023084', term: 'Itching', ptCode: '10037087', currency: 'Y', lang: 'en' },
    ];
    const searchDb = async (query: string) =>
      dbRows.filter((row) => row.term.toLowerCase().includes(query.toLowerCase()) || row.code === query);
    const dbStatus = { koCount: 90099, enCount: 90099, totalCount: 180198 };

    // 1. "당뇨"는 임상적으로 당뇨병(Diabetes mellitus)을 우선 추천하고 요당(Glycosuria)도 후보로 제시한다.
    const dm = await resolveLocalMeddraChat('당뇨 메드라 코드 알려줘', caseWith({}), {
      getStatus: async () => dbStatus,
      search: searchDb,
    });
    expect(dm.reply).toContain('| 당뇨 | 당뇨병 (10012601) | Diabetes mellitus |');
    expect(dm.reply).toContain('| 당뇨 | 당뇨 (10018473) | Glycosuria |');
    expect(dm.meddraTable?.rows.find((row) => row.code === '10012601')?.status).toBe('confirmed');

    // 제1형 당뇨병은 제2형과 다른 병이므로 제2형 코드를 권하지 않는다.
    const type1 = await lookupMeddraItemForChat('T1DM', async (query) => [
      ...(await searchDb(query)),
      ...(query === '제1형 당뇨병' ? [{ code: '10067584', term: '제1형 당뇨병', ptCode: '10067584', currency: 'Y', lang: 'ko' } as MeddraSearchHit] : []),
    ]);
    expect(JSON.stringify(type1)).toContain('10067584');
    expect(JSON.stringify(type1)).not.toMatch(/10045242|10012601/);

    // 2. "가려움증"도 대표 일치 외에 다른 후보(가려움 10023084, 소양감 10037087)를 함께 추천한다.
    const itch = await resolveLocalMeddraChat('가려움증', caseWith({}), {
      getStatus: async () => dbStatus,
      search: searchDb,
      terms: ['가려움증'],
      fromCurrentCase: false,
    });
    expect(itch.reply).toContain('10023084');
    expect(itch.reply).toContain('10037087');
    expect(itch.meddraTable?.rows.every((row) => row.status === 'candidate')).toBe(true);

    // 3. 8자리 코드 직접 조회 시 정확히 해당 코드를 확인하고 상위 PT LLT도 후보로 포함한다.
    const codeHit = await lookupMeddraItemForChat('가려움 (10023084)', searchDb);
    expect(codeHit.exact?.code).toBe('10023084');
    expect(formatBilingualMeddraLlt(codeHit.exact!)).toBe('가려움 (10023084) | Itching');
    expect(codeHit.candidates.map((c) => c.code)).toContain('10037087');

    // 4. DB에 없는 8자리 코드는 용어가 맞더라도 exact로 거짓 확정하지 않는다.
    const missingCode = await lookupMeddraItemForChat('가려움 (10999999)', searchDb);
    expect(missingCode.exact).toBeUndefined();
    expect(missingCode.candidates.map((c) => c.code)).toContain('10023084');

    // 5. 비교 질문 컨텍스트는 최근 대화의 코드까지 조회해 상위 PT 정보를 포함한다.
    const ctx = await buildMeddraPromptContext('둘 중 어느 쪽을 써야 해?', caseWith({}), undefined, {
      getStatus: async () => dbStatus,
      search: searchDb,
      recentMessages: [
        {
          id: 'a1',
          sender: 'ai',
          text: '1. **가려움 (10023084)** → 가려움 (10023084) | Itching\n   - 다른 후보: 소양감 (10037087) | Pruritus',
          meta: '로컬 MedDRA 조회',
        },
      ],
    });
    expect(ctx).toContain('가려움 (10023084) | Itching [상위 PT: 10037087]');
    expect(ctx).toContain('소양감 (10037087) | Pruritus');
    expect(ctx).toContain('한글 (코드번호) | 영문');
  });

  test('미일치 용어("위장 보호")에서도 어근 토큰 유사 후보를 찾고, 후속 질문("비슷한거는 없어?")에 직전 조회 맥락의 유사 후보를 LLM 컨텍스트로 주입한다', async () => {
    const dbRows: MeddraSearchHit[] = [
      { code: '10017944', term: '위장관 장애', ptCode: '10017944', currency: 'Y', lang: 'ko' },
      { code: '10017944', term: 'Gastrointestinal disorder', ptCode: '10017944', currency: 'Y', lang: 'en' },
      { code: '10017977', term: '위장관 통증', ptCode: '10017977', currency: 'Y', lang: 'ko' },
      { code: '10017977', term: 'Gastrointestinal pain', ptCode: '10017977', currency: 'Y', lang: 'en' },
    ];
    const searchDb = async (query: string) => {
      const q = query.trim().toLowerCase();
      return dbRows.filter((row) => row.term.toLowerCase().includes(q) || row.code === q);
    };

    const firstLookup = await resolveLocalMeddraChat('위장 보호 메드라 코드좀', caseWith({}), {
      getStatus: async () => ({ koCount: 90099, enCount: 90099, totalCount: 180198 }),
      search: searchDb,
    });
    expect(firstLookup.meddra?.outcome).toBe('no-match');
    expect(firstLookup.meddraTable?.rows.every((row) => row.note === '유사 후보')).toBe(true);
    expect(firstLookup.reply).toContain('10017944');

    const followUpCtx = await buildMeddraPromptContext('비슷한거는 없어?', caseWith({}), undefined, {
      getStatus: async () => ({ koCount: 90099, enCount: 90099, totalCount: 180198 }),
      search: searchDb,
      recentMessages: [
        { id: 'u1', sender: 'user', text: '위장 보호 메드라 코드좀', meta: '나' },
        {
          id: 'a1',
          sender: 'ai',
          text: firstLookup.reply,
          meta: firstLookup.meta,
          meddraLookup: firstLookup.meddra,
        },
      ],
    });
    expect(followUpCtx).toContain('위장 보호');
    expect(followUpCtx).toContain('10017944');
    expect(followUpCtx).not.toContain('- 비슷한거는 없어?:');
  });
});
