import { describe, expect, test } from 'vitest';
import { createBlankCase } from '../data/seedCases';
import { tokenizeKaersSummary } from '../utils/kaersHighlight';

describe('kaersHighlight', () => {
  test('highlights ADR terms, suspect drug aliases, and WHO-UMC causality grades', () => {
    const c = {
      ...createBlankCase(),
      detail: '의심의약품: 울트라셋\n# 2026-11-26\nULTRACET ER SEMI tab 복용 후 오심 발생',
      adrRows: [
        {
          term: '오심',
          meddra: '',
          startDate: '2026-11-26',
          endDate: '2026-11-26',
          timeNote: '',
          outcome: '회복됨',
          sae: '비중대',
          action: '용량변경없음',
        },
        {
          term: '발한(식은땀)',
          meddra: '',
          startDate: '',
          endDate: '',
          timeNote: '',
          outcome: '모름',
          sae: '비중대',
          action: '알 수 없음',
        },
      ],
      suspectRows: [
        {
          drug: 'ULTRACET ER SEMI tab (acetaminophen/tramadol)',
          kpicQuery: 'ULTRACET ER SEMI',
          dose: '1',
          doseNote: '',
          freq: '1',
          interval: '1',
          startDate: '2026-11-26',
          endDate: '',
          indication: '진통',
          meddraCode: '',
          action: '용량변경없음',
          rechallenge: '재투여하지 않음',
          lot: '',
        },
      ],
    };

    const text =
      '오심은 울트라셋 복용 약 3시간 후 발현하였으나, 발한(식은땀)은 원문 기록에서 확인되지 않아 WHO-UMC 기준 Possible로 판정한다.';
    const tokens = tokenizeKaersSummary(text, c);
    expect(tokens.filter((t) => t.kind === 'adr').map((t) => t.text)).toEqual(['오심', '발한(식은땀)']);
    expect(tokens.filter((t) => t.kind === 'drug').map((t) => t.text)).toEqual(['울트라셋']);
    expect(tokens.filter((t) => t.kind === 'grade').map((t) => t.text)).toEqual(['WHO-UMC 기준 Possible']);
  });
});
