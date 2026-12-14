import { describe, expect, it, vi } from 'vitest';
import { collectMedicalSourceTerms, isMedicalQuestion, prepareMedicalSources, safeMedicalSourceUrl, verifyAnswerCitations } from '../utils/medicalSources';

describe('medical source lookup', () => {
  it('recognizes short medical and EMR questions without making document actions medical questions', () => {
    expect(isMedicalQuestion('두통이란?')).toBe(true);
    expect(isMedicalQuestion('vancomycin?')).toBe(true);
    expect(isMedicalQuestion('EMR의 발진이 왜 발생했어?')).toBe(true);
    expect(isMedicalQuestion('발진 부분을 보고서에 정리해줘')).toBe(false);
    expect(isMedicalQuestion('이 환자의 약물 부작용이 무엇인지 확인하고 리뷰해줘')).toBe(false);
    expect(isMedicalQuestion('약물 리뷰가 뭐야?')).toBe(true);
    expect(collectMedicalSourceTerms('반코마이신 설명').drug).toBe('vancomycin');
  });
  it('rejects links containing identifying parameters or non-public identifiers', () => {
    expect(safeMedicalSourceUrl('https://pubmed.ncbi.nlm.nih.gov/12345678/?name=patient')).toBeUndefined();
    expect(safeMedicalSourceUrl('https://nedrug.mfds.go.kr/searchDrug?itemName=patient')).toBeUndefined();
    expect(safeMedicalSourceUrl('https://pubmed.ncbi.nlm.nih.gov/12345678/')).toBe('https://pubmed.ncbi.nlm.nih.gov/12345678/');
    expect(safeMedicalSourceUrl('https://www.health.kr/drug/2017110300001')).toBeTruthy();
    expect(safeMedicalSourceUrl('https://dailymed.nlm.nih.gov/dailymed/drugInfo.cfm?setid=12345678-1234-1234-1234-123456789abc')).toBeTruthy();
    expect(safeMedicalSourceUrl('https://dailymed.nlm.nih.gov/dailymed/drugInfo.cfm?setid=12345678-1234-1234-1234-123456789abc&name=patient')).toBeUndefined();
  });
  it('rejects site roots, index pages, and generic drug search urls', () => {
    expect(safeMedicalSourceUrl('https://nedrug.mfds.go.kr/')).toBeUndefined();
    expect(safeMedicalSourceUrl('https://medlineplus.gov/')).toBeUndefined();
    expect(safeMedicalSourceUrl('https://medlineplus.gov/healthtopics.html')).toBeUndefined();
    expect(safeMedicalSourceUrl('https://nedrug.mfds.go.kr/searchDrug?itemName=vancomycin')).toBeUndefined();
    expect(safeMedicalSourceUrl('https://www.health.kr/drug-info/ingredient')).toBeUndefined();
    expect(safeMedicalSourceUrl('https://medlineplus.gov/headache.html')).toBe('https://medlineplus.gov/headache.html');
    expect(safeMedicalSourceUrl('https://www.who.int/publications/m/item/WHO-causality-assessment')).toBe('https://www.who.int/publications/m/item/WHO-causality-assessment');
    expect(safeMedicalSourceUrl('https://www.fda.gov/safety/reporting-serious-problems-fda/what-serious-adverse-event/')).toBe('https://www.fda.gov/safety/reporting-serious-problems-fda/what-serious-adverse-event/');
  });
  it('sends only fixed medical vocabulary, never patient text', async () => {
    const lookup = vi.fn().mockResolvedValue([]);
    const terms = collectMedicalSourceTerms('환자 홍길동 123456의 acetaminophen 복용 후 발진을 설명해줘');
    await prepareMedicalSources(terms, lookup);
    expect(lookup).toHaveBeenCalledWith('acetaminophen', 'acetaminophen', undefined, 'rash');
    expect(JSON.stringify(lookup.mock.calls)).not.toContain('홍길동');
    expect(JSON.stringify(lookup.mock.calls)).not.toContain('123456');
  });
  it('does not treat an unavailable source as evidence', async () => {
    const result = await prepareMedicalSources(collectMedicalSourceTerms('두통이란?'), vi.fn().mockRejectedValue(new Error('offline')));
    expect(result.sources[0].label).toContain('개별 근거를 확인하지 못했습니다');
    expect(result.sources[1].url).toBe('https://medlineplus.gov/headache.html');
    expect(result.prompt).toContain('확인된 개별 출처 없음');
  });
  it('releases a pending lookup when the request is cancelled', async () => {
    const controller = new AbortController();
    const lookup = vi.fn().mockImplementation(() => new Promise(() => {}));
    const pending = prepareMedicalSources(collectMedicalSourceTerms('vancomycin?'), lookup, controller.signal);
    controller.abort();
    await expect(pending).resolves.toMatchObject({ prompt: expect.stringContaining('확인된 개별 출처 없음') });
  });
  it('audits only identifiers and distinguishes mismatches from evidence', async () => {
    const audit = vi.fn().mockResolvedValue([{ raw: 'PMID:12345678', status: 'mismatch', url: 'https://pubmed.ncbi.nlm.nih.gov/12345678/', reason: '불일치' }]);
    const result = await verifyAnswerCitations('환자 홍길동 PMID:12345678', ['acetaminophen'], audit);
    expect(audit).toHaveBeenCalledWith('PMID:12345678', ['acetaminophen']);
    expect(result[0].label).toContain('불일치');
    expect(result[0].url).toBeUndefined();
  });

  it('keeps every verified source, excerpt, and citation identifier without app-level caps', async () => {
    const items = Array.from({ length: 4 }, (_, index) => ({
      drug: 'acetaminophen',
      role: `후보 ${index}`,
      status: '학술 문헌',
      quote: `합성 근거 ${index} ${'상세 '.repeat(200)}`,
      sourceLabel: `Synthetic ${index}`,
      url: `https://pubmed.ncbi.nlm.nih.gov/${12345670 + index}/`,
    }));
    const prepared = await prepareMedicalSources(
      collectMedicalSourceTerms('acetaminophen rash'),
      vi.fn().mockResolvedValue(items),
    );
    expect(prepared.sources.filter((source) => source.label.startsWith('성분 문헌'))).toHaveLength(4);
    expect(prepared.prompt).toContain('Synthetic 3');
    expect(prepared.prompt).toContain('상세 '.repeat(200).trim());

    const identifiers = Array.from({ length: 12 }, (_, index) => `PMID:${12345670 + index}`).join(' ');
    const audit = vi.fn().mockResolvedValue([]);
    await verifyAnswerCitations(identifiers, ['acetaminophen'], audit);
    expect(audit.mock.calls[0][0].split('\n')).toHaveLength(12);
  });
});
