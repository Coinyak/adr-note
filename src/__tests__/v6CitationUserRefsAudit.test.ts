import { describe, expect, test } from 'vitest';
import { DEFAULT_REPORT_CONFIG } from '../data/seedCases';
import { indexEmrLocal } from '../domain/emrIndex/index';
import { verifyLiteratureCitationAudit } from '../domain/verification/citationAudit';
import { runLongEmrPipeline } from '../workspace/ai/longEmrPipeline';

describe('PR C-1: 정확한 식별자 정규화 일치 (부분 문자열 오탐 차단)', () => {
  test('PMID·DOI 부분 문자열 일치와 단순 관리번호 일치를 차단하고 공식 URL을 인식한다', () => {
    const partialPmid = verifyLiteratureCitationAudit({
      opinion: '문헌(PMID 12345678)을 참고함.',
      evidence: [{ drug: 'Alpha', status: '실시간 확인됨 ✓', quote: 'Related paper PMID 123456789' }],
    });
    expect(partialPmid.badges[0].status).toBe('미존재');
    expect(partialPmid.violations.some((v) => v.code === 'V6' && v.severity === 'error')).toBe(true);

    const adminNumber = verifyLiteratureCitationAudit({
      opinion: '문헌(PMID 12345678)을 참고함.',
      evidence: [{ drug: 'Alpha', status: '실시간 확인됨 ✓', quote: '자료 관리번호 12345678 참조' }],
    });
    expect(adminNumber.badges[0].status).toBe('미존재');
    expect(adminNumber.violations.some((v) => v.code === 'V6' && v.severity === 'error')).toBe(true);

    const partialDoi = verifyLiteratureCitationAudit({
      opinion: '문헌(DOI 10.1234/test)을 참고함.',
      evidence: [{ drug: 'Alpha', status: '실시간 확인됨 ✓', quote: 'DOI 10.1234/testing' }],
    });
    expect(partialDoi.badges[0].status).toBe('미존재');
    expect(partialDoi.violations.some((v) => v.code === 'V6' && v.severity === 'error')).toBe(true);

    const pubmedUrl = verifyLiteratureCitationAudit({
      opinion: '문헌(PMID 12345678)을 참고함.',
      evidence: [{ drug: 'Alpha', status: '실시간 확인됨 ✓', quote: '발진 보고', url: 'https://pubmed.ncbi.nlm.nih.gov/12345678/' }],
    });
    expect(pubmedUrl.badges[0].status).toBe('확인됨');
    expect(pubmedUrl.violations).toEqual([]);
  });
});

describe('PR C-1 (C2): 공식 검증·사용자 제공·링크 전용·미제공·외부 불일치 구분', () => {
  test('사용자 제공 참고자료의 PMID·DOI는 공식 검증 완료로 승격하지 않으면서 환각 오류·수리를 유발하지 않는다', async () => {
    const raw = '2026-12-01 합성약 A 10mg 투여 후 2026-12-02 발진 발생. 중단 후 호전.';
    const doc = indexEmrLocal(raw, 'case_c2_user_ref', { referenceDate: '2026-12-16' });
    const span = doc.spans[0];
    const quote = span.rawExcerpt.trim().slice(0, 10);

    const audit = verifyLiteratureCitationAudit({
      opinion: '합성약 A 발진 보고(PMID 33333333, DOI 10.5555/user-ref)를 참고했습니다.',
      evidence: [{ drug: '합성약 A', status: '실시간 확인됨 ✓', quote: '공식 문헌 PMID 11111111' }],
      userRefs: [{ name: '합성약 A 자료', role: '보조 참고 (기준 아님)', summary: '합성약 A 관련 발진 문헌 PMID 33333333, DOI 10.5555/user-ref' }],
    });
    expect(audit.badges.map((b) => [b.id, b.status, b.label])).toEqual([
      ['33333333', '확인 불가', '사용자 제공 참고자료 (외부 미검증)'],
      ['10.5555/user-ref', '확인 불가', '사용자 제공 참고자료 (외부 미검증)'],
    ]);
    expect(audit.violations.some((v) => v.severity === 'error')).toBe(false);

    // 실제 파이프라인에서도 repairCalls가 0회여야 한다.
    const out = await runLongEmrPipeline({
      rawEmr: raw,
      caseId: 'case_c2_user_ref',
      reportConfig: DEFAULT_REPORT_CONFIG,
      doc,
      skipLiterature: true,
      evidence: [{ drug: '합성약 A', role: '1순위', status: '실시간 확인됨 ✓', quote: '공식 문헌 PMID 11111111', sourceLabel: 'PubMed', url: '' }],
      userRefs: [{ id: 'u1', name: '합성약 A 자료', role: '보조 참고 (기준 아님)', summary: '합성약 A 관련 발진 문헌 PMID 33333333' }],
      callAi: async (_prompt, meta) => {
        if (meta.stage === 'extract') {
          return JSON.stringify({
            adrRows: [{ term: '발진', startDate: '2026-12-02', endDate: '', outcome: '회복됨', sae: '비중대', action: '', evidenceSpans: [{ spanId: span.spanId, quote }] }],
            suspectRows: [{ drug: '합성약 A 10mg', dose: '10mg', startDate: '2026-12-01', endDate: '', indication: '', action: '투여중지', rechallenge: '모름', evidenceSpans: [{ spanId: span.spanId, quote }] }],
            concomRows: [],
            clinicalReasoning: { onset: '투여 후 발진' },
            questions: [],
          });
        }
        return JSON.stringify({
          opinion: '합성약 A 발진 보고(PMID 33333333)를 참고했습니다.',
          causality: { who: 'Possible (가능함)' },
        });
      },
    });
    expect(out.repairCalls).toBe(0);
    expect(out.violations.filter((v) => v.code === 'V6' && v.severity === 'error')).toEqual([]);
  });

  test('링크 전용 인용·외부 불일치·요약 미입력 placeholder·미제공 인용을 정확히 구분한다', () => {
    const linkOnly = verifyLiteratureCitationAudit({
      opinion: 'PMID 44444444 참고.',
      evidence: [{ drug: 'Alpha', status: '직접 링크 연결됨 (본문 미추출)', quote: '', url: 'https://pubmed.ncbi.nlm.nih.gov/44444444/' }],
    });
    expect(linkOnly.badges[0]).toMatchObject({ status: '확인 불가', label: '링크만 제공됨 (본문 미확인)' });
    expect(linkOnly.violations.some((v) => v.severity === 'error')).toBe(false);
    expect(linkOnly.violations.some((v) => v.severity === 'warning')).toBe(true);

    const externalMismatch = verifyLiteratureCitationAudit({
      opinion: 'PMID 33333333 참고.',
      userRefs: [{ name: '자료', role: '보조 참고 (기준 아님)', summary: 'PMID 33333333' }],
      citationAudits: [{ raw: 'PMID 33333333', status: 'mismatch', reason: '제목 불일치' }],
    });
    expect(externalMismatch.badges[0].status).toBe('불일치');
    expect(externalMismatch.violations.some((v) => v.severity === 'error')).toBe(true);

    const placeholderRef = verifyLiteratureCitationAudit({
      opinion: 'PMID 55555555 참고.',
      userRefs: [{ name: 'PMID 55555555', role: '보조 참고 (기준 아님)', summary: '요약 미입력' }],
    });
    expect(placeholderRef.badges[0].status).toBe('미존재');
    expect(placeholderRef.violations.some((v) => v.severity === 'error')).toBe(true);
  });
});

describe('PR C-1 (C1): 다른 약의 동일 증상 문헌을 허가사항 근거로 통과시키지 않는다', () => {
  test('Alpha 허가사항 발진 주장에 Beta 문헌만 있으면 V6 경고하고 Alpha 문헌은 통과한다', () => {
    const mismatch = verifyLiteratureCitationAudit({
      opinion: 'Alpha 허가사항에 발진이 기재되어 있다.',
      suspectRows: [{ drug: 'Alpha' }],
      adrRows: [{ term: '발진' }],
      evidence: [{ drug: 'Beta', status: '실시간 확인됨 ✓', quote: '발진이 보고됨' }],
    });
    expect(mismatch.violations.some((v) => v.code === 'V6' && v.details?.reason === 'license_drug_mismatch')).toBe(true);

    const validDrugInMetaOnly = verifyLiteratureCitationAudit({
      opinion: 'Alpha 허가사항에 발진이 기재되어 있다.',
      suspectRows: [{ drug: 'Alpha' }],
      adrRows: [{ term: '발진' }],
      evidence: [{ drug: 'Alpha', status: '실시간 확인됨 ✓', quote: '발진이 보고됨' }],
    });
    expect(validDrugInMetaOnly.violations).toEqual([]);

    const negated = verifyLiteratureCitationAudit({
      opinion: 'Alpha 허가사항에는 발진이 기재되어 있지 않다.',
      suspectRows: [{ drug: 'Alpha' }],
      adrRows: [{ term: '발진' }],
      evidence: [{ drug: 'Beta', status: '실시간 확인됨 ✓', quote: '발진이 보고됨' }],
    });
    expect(negated.violations).toEqual([]);

    // 변형 사례: Gamma 간독성 주장에 Delta 문헌만 있으면 경고
    const variantMismatch = verifyLiteratureCitationAudit({
      opinion: 'Gamma 첨부문서상 간독성이 명시되어 있습니다.',
      suspectRows: [{ drug: 'Gamma' }],
      adrRows: [{ term: '간독성' }],
      evidence: [{ drug: 'Delta', status: '실시간 확인됨 ✓', quote: '간독성 발생 가능' }],
    });
    expect(variantMismatch.violations.some((v) => v.code === 'V6' && v.details?.reason === 'license_drug_mismatch')).toBe(true);
  });

  test('용량·공통 접두어 단독 일치를 막고 숫자 약명과 제목 약명+인용문 증상은 보존한다', () => {
    const doseMismatch = verifyLiteratureCitationAudit({
      opinion: 'Alpha 10mg 허가사항에 발진이 기재되어 있다.',
      suspectRows: [{ drug: 'Alpha 10mg' }],
      adrRows: [{ term: '발진' }],
      evidence: [{ drug: 'Beta 10mg', status: '실시간 확인됨 ✓', quote: '발진이 보고됨' }],
    });
    expect(doseMismatch.violations.some((v) => v.code === 'V6' && v.details?.reason === 'license_drug_mismatch')).toBe(true);

    const syntheticPrefixMismatch = verifyLiteratureCitationAudit({
      opinion: '합성약 A 10mg 허가사항에 발진이 기재되어 있다.',
      suspectRows: [{ drug: '합성약 A 10mg' }],
      adrRows: [{ term: '발진' }],
      evidence: [{ drug: '합성약 B 10mg', status: '실시간 확인됨 ✓', quote: '발진이 보고됨' }],
    });
    expect(syntheticPrefixMismatch.violations.some((v) => v.code === 'V6' && v.details?.reason === 'license_drug_mismatch')).toBe(true);

    const syntheticSameDrug = verifyLiteratureCitationAudit({
      opinion: '합성약 A 10mg 허가사항에 발진이 기재되어 있다.',
      suspectRows: [{ drug: '합성약 A 10mg' }],
      adrRows: [{ term: '발진' }],
      evidence: [{ drug: '', sourceLabel: '식약처 허가사항 — 합성약 A', status: '실시간 확인됨 ✓', quote: '발진이 보고됨' }],
    });
    expect(syntheticSameDrug.violations).toEqual([]);

    const numericDrugPass = verifyLiteratureCitationAudit({
      opinion: '5-FU 허가사항에 구내염이 기재되어 있다.',
      suspectRows: [{ drug: '5-FU 500mg/m2' }],
      adrRows: [{ term: '구내염' }],
      evidence: [{ drug: '', sourceLabel: '식약처 허가사항 — 5-FU 주사제', status: '실시간 확인됨 ✓', quote: '구내염 발생 가능' }],
    });
    expect(numericDrugPass.violations).toEqual([]);

    const numericDrugDoseOnlyMismatch = verifyLiteratureCitationAudit({
      opinion: '5-FU 500mg 허가사항에 구내염이 기재되어 있다.',
      suspectRows: [{ drug: '5-FU 500mg' }],
      adrRows: [{ term: '구내염' }],
      evidence: [{ drug: 'Other 500mg', status: '실시간 확인됨 ✓', quote: '구내염 발생 가능' }],
    });
    expect(numericDrugDoseOnlyMismatch.violations.some((v) => v.code === 'V6' && v.details?.reason === 'license_drug_mismatch')).toBe(true);
  });
});
