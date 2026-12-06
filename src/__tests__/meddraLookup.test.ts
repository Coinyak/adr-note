import { describe, expect, test } from 'vitest';
import { createBlankCase } from '../data/seedCases';
import type { MeddraSearchHit } from '../services/tauriBridge';
import type { AdrCase } from '../types/adr';
import { applyStructuredProposal } from '../utils/adrUpdate';
import {
  enrichCaseMeddra,
  lookupMeddraForTerms,
  pickAutoMeddraHit,
} from '../workspace/meddraLookup';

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
    expect(enriched.meddra).toEqual([{ ko: '두드러기', en: '두드러기', code: '10012401' }]);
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
    expect(applied.meddra).toEqual([{ ko: '두드러기', en: '두드러기', code: '10012401' }]);

    const alreadyTagged = caseWith({
      adrRows: [],
      meddra: [{ ko: '두드러기', en: '두드러기', code: '10012401' }],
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
