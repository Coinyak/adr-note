import { expect, test, vi } from 'vitest';
import { createBlankCase } from '../data/seedCases';
import type { MeddraSearchHit } from '../services/tauri/meddra';
import type { AdrCase } from '../types/adr';
import { resolveLocalMeddraChat } from '../workspace/meddraLookup';

function caseWith(over: Partial<AdrCase>): AdrCase {
  return { ...createBlankCase(), id: 'meddra_synth', isBlank: false, ...over };
}

test('validates each code in a multi-code request independently, including different PTs and one unregistered code', async () => {
  const rows: MeddraSearchHit[] = [
    { code: '10023084', term: '가려움', ptCode: '10037087', currency: 'Y', lang: 'ko' },
    { code: '10037087', term: '소양감', ptCode: '10037087', currency: 'Y', lang: 'ko' },
    { code: '10012401', term: '두드러기', ptCode: '10012401', currency: 'Y', lang: 'ko' },
  ];
  const search = vi.fn(async (query: string) =>
    rows.filter((row) => row.code === query || row.term.toLowerCase().includes(query.toLowerCase())),
  );
  const expand = vi.fn(async () => []);
  const deps = {
    getStatus: async () => ({ koCount: rows.length, enCount: 0, totalCount: rows.length }),
    search,
    expandUnmatchedWithAi: expand,
  };

  const twoCodes = await resolveLocalMeddraChat('10023084랑 10012401 조회해줘', caseWith({}), deps);
  expect(search).toHaveBeenCalledWith('10023084');
  expect(search).toHaveBeenCalledWith('10012401');
  expect(twoCodes.reply).toContain('가려움 (10023084)');
  expect(twoCodes.reply).toContain('두드러기 (10012401)');
  // 상위 PT 소양감은 별도 행이 아니라 펼침 상세 정보로 유지한다.
  expect(twoCodes.meddraTable?.rows.map((row) => row.code)).toEqual(['10023084', '10012401']);
  expect(twoCodes.meddraTable?.rows.find((row) => row.code === '10023084')?.ptCode).toBe('10037087');
  expect(twoCodes.meddraTable?.rows.find((row) => row.code === '10023084')?.ptTerm).toBe('소양감');
  expect(twoCodes.meddra?.outcome).toBe('matched');
  expect(expand).not.toHaveBeenCalled();

  search.mockClear();
  const oneMissing = await resolveLocalMeddraChat('10023084랑 10999999 조회해줘', caseWith({}), deps);
  expect(search).toHaveBeenCalledWith('10023084');
  expect(search).toHaveBeenCalledWith('10999999');
  expect(oneMissing.reply).toContain('10023084');
  expect(oneMissing.reply).toContain('10999999');
  expect(oneMissing.reply).toContain('로컬 DB 일치 항목 없음');
  // 명시적 8자리 코드는 AI 용어 해석으로 보내지 않는다.
  expect(expand).not.toHaveBeenCalled();
});
