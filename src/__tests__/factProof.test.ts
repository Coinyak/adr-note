import { beforeEach, describe, expect, test, vi } from 'vitest';
import {
  runCrossVerification,
  verifyLiteratureCitationAudit,
  verifyParity,
} from '../domain/verification/crossVerify';

const meddraMocks = vi.hoisted(() => ({
  getMeddraStatusSafe: vi.fn(),
  searchMeddraSafe: vi.fn(),
}));
vi.mock('../services/tauri/meddra', () => meddraMocks);

import { collectMeddraDictionaryForRows } from '../workspace/ai/meddraVerificationSnapshot';

beforeEach(() => {
  meddraMocks.getMeddraStatusSafe.mockReset();
  meddraMocks.searchMeddraSafe.mockReset();
});

describe('V6 경량 팩트 증명 커널 — words_ok / refs_ok', () => {
  test('허가사항·첨부문서 언급이 선조회 문헌의 대상 이상반응·약물 근거와 무관하면 주의한다', () => {
    const result = verifyLiteratureCitationAudit({
      opinion: '허가사항에 기재된 발진 이상반응으로 판단합니다.',
      evidence: [{ quote: 'Synthetic general product information without matching content.' }],
      adrRows: [{ term: '발진' }],
      suspectRows: [{ drug: '합성약 A 10mg' }],
    });
    const warning = result.violations.find((item) => item.code === 'V6');
    expect(warning?.severity).toBe('warning');
    expect(warning?.message).toContain('허가사항');
    expect(warning?.message).toContain('확인하지 못했습니다');
  });

  test('대상 이상반응 또는 약물이 문헌 quote에 있으면 허가사항 언급을 통과시킨다', () => {
    const byAdr = verifyLiteratureCitationAudit({
      opinion: '허가사항에 명시된 발진 보고가 있습니다.',
      evidence: [{ quote: '합성약 A 허가사항에 발진이 기재되어 있습니다.', drug: '합성약 A' }],
      adrRows: [{ term: '발진' }],
      suspectRows: [{ drug: '합성약 A 10mg' }],
    });
    expect(byAdr.violations).toEqual([]);
    const byDrug = verifyLiteratureCitationAudit({
      opinion: '첨부문서에 따라 평가했습니다.',
      evidence: [{ quote: '합성약 A 첨부문서 요약', drug: '합성약 A 10mg' }],
      adrRows: [{ term: '두통' }],
      suspectRows: [{ drug: '합성약 A 10mg' }],
    });
    expect(byDrug.violations).toEqual([]);
  });

  test('근거가 비어 있거나 quote가 비어 있으면 첨부문서 언급도 주의한다', () => {
    const empty = verifyLiteratureCitationAudit({
      opinion: '첨부문서를 근거로 판단합니다.',
      evidence: [],
      adrRows: [{ term: '발진' }],
    });
    expect(empty.violations.some((item) => item.code === 'V6' && item.severity === 'warning')).toBe(true);
    // 확인하지 못했다고 쓴 의견에도 '인용했다'고 단정하지 않는다.
    const notCited = verifyLiteratureCitationAudit({
      opinion: '조회된 허가사항이 없어 알려진 이상반응인지는 확인하지 못했습니다.',
      evidence: [],
      adrRows: [{ term: '발진' }],
    });
    expect(notCited.violations.map((item) => [item.severity, item.message])).toEqual([
      ['warning', '조회된 공식 문헌·허가사항 자료가 없어 글에 나온 허가사항 언급을 확인하지 못했습니다.'],
    ]);
    const blankQuote = verifyLiteratureCitationAudit({
      opinion: '첨부문서를 근거로 판단합니다.',
      evidence: [{ quote: '   ' }],
      adrRows: [{ term: '발진' }],
    });
    expect(blankQuote.violations.map((item) => [item.severity, item.message])).toEqual([
      ['warning', '조회된 공식 문헌·허가사항 자료가 없어 글에 나온 허가사항 언급을 확인하지 못했습니다.'],
    ]);
    const linkOnly = verifyLiteratureCitationAudit({
      opinion: '첨부문서를 근거로 판단합니다.',
      evidence: [{ status: '직접 링크 연결됨 (본문 미추출)', quote: '' }],
      adrRows: [{ term: '발진' }],
    });
    expect(linkOnly.violations.map((item) => [item.severity, item.message])).toEqual([
      ['warning', '조회된 공식 문헌·허가사항 자료가 없어 글에 나온 허가사항 언급을 확인하지 못했습니다.'],
    ]);
    const unrelated = verifyLiteratureCitationAudit({
      opinion: '특별한 인용 없이 평가했습니다.',
      evidence: [],
      adrRows: [{ term: '발진' }],
    });
    expect(unrelated.violations).toEqual([]);
  });

  test('verifyParity는 회복 결과 안내만 있으면 ok: true, 중대성 오류는 ok: false를 돌려준다', () => {
    const otherDeath = verifyParity({
      opinion: '배우자 사망 후 발생한 발진으로 판단합니다.',
      adrRows: [{ term: '발진', outcome: '회복중', sae: '비중대' }],
    });
    expect(otherDeath.ok).toBe(true);
    expect(otherDeath.violations).toHaveLength(1);
    expect(otherDeath.violations[0].severity).toBe('warning');

    const unrecovered = verifyParity({
      opinion: '발진은 미회복 상태로 판단합니다.',
      adrRows: [{ term: '발진', outcome: '회복중', sae: '비중대' }],
    });
    expect(unrecovered.ok).toBe(true);
    expect(unrecovered.violations).toHaveLength(1);
    expect(unrecovered.violations[0].message).toContain('미회복');

    const seriousError = verifyParity({
      opinion: '[중대한 이상사례] 발진은 회복중으로 판단합니다.',
      adrRows: [{ term: '발진', outcome: '회복중', sae: '비중대' }],
    });
    expect(seriousError.ok).toBe(false);
    expect(seriousError.violations.some((item) => item.severity === 'error')).toBe(true);
  });

  test('MedDRA LLT 코드는 로컬 사전 엔트리가 있을 때만 currency=Y 여부를 검증한다', () => {
    const base = {
      opinion: '평가 요약입니다.',
      adrRows: [{ term: '구역', meddra: '10028813' }],
    };
    expect(verifyLiteratureCitationAudit(base).violations).toEqual([]);
    expect(verifyLiteratureCitationAudit({
      ...base,
      meddraDictionary: { loaded: true, entries: [{ code: '10028813', currency: 'Y', term: '구역' }] },
    }).violations).toEqual([]);
    const retired = verifyLiteratureCitationAudit({
      ...base,
      meddraDictionary: { loaded: true, entries: [{ code: '10028813', currency: 'N', term: '구역' }] },
    });
    expect(retired.violations.some((item) => item.code === 'V6' && item.message.includes('10028813') && item.message.includes('사용하지 않는'))).toBe(true);
    const missing = verifyLiteratureCitationAudit({
      ...base,
      meddraDictionary: { loaded: true, entries: [] },
    });
    expect(missing.violations.some((item) => item.code === 'V6' && item.message.includes('확인하지 못했습니다'))).toBe(true);
    const notEight = verifyLiteratureCitationAudit({
      opinion: '평가 요약입니다.',
      adrRows: [{ term: '구역', meddra: '123' }],
      suspectRows: [{ drug: '합성약 A', meddraCode: '20000001' }],
      meddraDictionary: { loaded: true, entries: [{ code: '20000001', currency: 'N' }] },
    });
    expect(notEight.violations).toHaveLength(1);
    expect(notEight.violations[0].message).toContain('합성약 A');
  });

  test('runCrossVerification이 표 행과 MedDRA 사전 스냅샷을 V6에 전달한다', () => {
    const result = runCrossVerification({
      opinion: '허가사항에 기재된 구역으로 판단합니다.',
      evidence: [{ quote: 'Synthetic unrelated paragraph', drug: '합성약 A', sourceLabel: 'OpenFDA', url: 'https://example.test' }],
      parsedRows: {
        adrRows: [{ term: '구역', meddra: '10028813' }],
        suspectRows: [{ drug: '합성약 A 10mg' }],
        concomRows: [],
      },
      meddraDictionary: { loaded: true, entries: [{ code: '10028813', currency: 'N' }] },
    });
    const v6 = result.violations.filter((item) => item.code === 'V6');
    expect(v6.length).toBeGreaterThanOrEqual(2);
    expect(v6.some((item) => item.message.includes('허가사항'))).toBe(true);
    expect(v6.some((item) => item.message.includes('10028813'))).toBe(true);
    expect(v6.every((item) => item.severity === 'warning')).toBe(true);
  });

  test('인용 감사는 정규화된 식별자로 대조하고 불일치·미존재 감사 결과를 V6 위반으로 남긴다', () => {
    const normalized = verifyLiteratureCitationAudit({
      opinion: '근거 문헌 PMID:12345678을 참고했습니다.',
      citationAudits: [{ raw: 'PMID: 12345678', status: 'ok', reason: '확인' }],
    });
    expect(normalized.violations).toEqual([]);
    const mismatch = verifyLiteratureCitationAudit({
      opinion: '근거 문헌 PMID: 12345678을 참고했습니다.',
      citationAudits: [{ raw: 'PMID: 12345678', status: 'mismatch', reason: '다른 문헌' }],
    });
    expect(mismatch.violations.some((item) => item.code === 'V6' && item.severity === 'error' && item.message.includes('12345678'))).toBe(true);
    const fabricated = verifyLiteratureCitationAudit({
      opinion: '근거 문헌 10.1056/synthetic.2024를 참고했습니다.',
      citationAudits: [{ raw: '10.1056/synthetic.2024', status: 'fabricated', reason: '미존재' }],
    });
    expect(fabricated.violations.some((item) => item.code === 'V6' && item.message.includes('synthetic.2024'))).toBe(true);
  });

  test('MedDRA 조회 실패 코드는 미등록 경고로 바꾸지 않고 성공한 코드는 보존한다', async () => {
    const skipped = verifyLiteratureCitationAudit({
      opinion: '평가 요약입니다.',
      adrRows: [{ term: '구역', meddra: '10028813' }, { term: '두통', meddra: '10011111' }],
      meddraDictionary: { loaded: true, entries: [{ code: '10028813', currency: 'Y' }], failedCodes: ['10011111'] },
    });
    expect(skipped.violations).toEqual([]);
    meddraMocks.getMeddraStatusSafe.mockResolvedValueOnce({ koCount: 2, enCount: 0, totalCount: 2 });
    meddraMocks.searchMeddraSafe
      .mockResolvedValueOnce([{ code: '10028813', term: '구역', ptCode: '10028813', currency: 'N', lang: 'ko' }])
      .mockRejectedValueOnce(new Error('lookup failed'));
    expect(await collectMeddraDictionaryForRows([
      { meddra: '10028813' }, { meddra: '10011111' },
    ])).toEqual({
      loaded: true,
      entries: [{ code: '10028813', term: '구역', currency: 'N' }],
      failedCodes: ['10011111'],
    });
  });

  test('MedDRA 사전 스냅샷 도우미는 사전이 미탑재거나 조회 불가면 undefined를 돌려준다', async () => {
    expect(await collectMeddraDictionaryForRows([{ meddra: '' }])).toBeUndefined();
    meddraMocks.getMeddraStatusSafe.mockResolvedValueOnce(null);
    expect(await collectMeddraDictionaryForRows([{ meddra: '10028813' }])).toBeUndefined();
    meddraMocks.getMeddraStatusSafe.mockResolvedValueOnce({ koCount: 0, enCount: 0, totalCount: 0 });
    expect(await collectMeddraDictionaryForRows([{ meddra: '10028813' }])).toBeUndefined();
    meddraMocks.getMeddraStatusSafe.mockResolvedValueOnce({ koCount: 1, enCount: 0, totalCount: 1 });
    meddraMocks.searchMeddraSafe.mockResolvedValueOnce(null);
    expect(await collectMeddraDictionaryForRows([{ meddra: '10028813' }])).toBeUndefined();
    meddraMocks.getMeddraStatusSafe.mockResolvedValueOnce({ koCount: 1, enCount: 0, totalCount: 1 });
    meddraMocks.searchMeddraSafe.mockResolvedValueOnce([
      { code: '10028813', term: '구역', ptCode: '10028813', currency: 'Y', lang: 'ko' },
      { code: '10099999', term: '다른 용어', ptCode: '10099999', currency: 'Y', lang: 'ko' },
    ]);
    expect(await collectMeddraDictionaryForRows([{ meddra: '10028813' }])).toEqual({
      loaded: true,
      entries: [{ code: '10028813', term: '구역', currency: 'Y' }],
    });
  });
});
