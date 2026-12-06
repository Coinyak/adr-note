import { describe, expect, test } from 'vitest';
import { createBlankCase } from '../data/seedCases';
import type { AdrCase } from '../types/adr';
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
});
