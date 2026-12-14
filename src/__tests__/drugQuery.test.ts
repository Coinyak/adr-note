import { describe, expect, test } from 'vitest';
import {
  collectCaseLiteratureTargets,
  collectCitationExpectedTerms,
  extractEnglishGeneric,
  extractEnglishGenerics,
  groupLiteratureByDrug,
  hasCitationIdentifier,
  isLinkOnlyLiteratureItem,
  parseDrugIdentity,
  resolveLiteratureTarget,
} from '../utils/drugQuery';

describe('drugQuery', () => {
  test('extracts English generic inside parentheses and preserves kpicQuery and displayDrug', () => {
    const resolved = resolveLiteratureTarget({
      drug: '다잘렉스주 100mg/5mL (Daratumumab · IV)',
      kpicQuery: '다잘렉스주',
    });
    expect(resolved).toEqual({
      displayDrug: '다잘렉스주 100mg/5mL',
      drugQuery: '다잘렉스주',
      genericEn: 'daratumumab',
    });
  });

  test('extracts standalone English drug names and strips doses, routes, and salts', () => {
    expect(extractEnglishGeneric('Acetaminophen 650mg PO')).toBe('acetaminophen');
    expect(extractEnglishGeneric('Ceftriaxone sodium 2g IV')).toBe('ceftriaxone');
    expect(extractEnglishGeneric('Amphotericin B 50mg IV')).toBe('amphotericin b');
  });

  test('falls back to built-in Korean generic mapping when only Korean name is present', () => {
    expect(extractEnglishGeneric('벨케이드주')).toBe('bortezomib');
    expect(extractEnglishGeneric('이소니아지드정 300mg')).toBe('isoniazid');
    expect(extractEnglishGeneric('Alpit 5mg IV')).toBe('cimetropium bromide');
    expect(extractEnglishGeneric('Amoprel 1.67/16.67/4.17mg')).toBe('amlodipine');
    expect(extractEnglishGeneric('크레스토정 10mg')).toBe('rosuvastatin');
    expect(extractEnglishGeneric('리피토정 20mg')).toBe('atorvastatin');
    expect(extractEnglishGeneric('프로포폴 주사')).toBe('propofol');
  });

  test('returns undefined when no English generic or mapping exists', () => {
    expect(extractEnglishGeneric('미지의신약정 10mg')).toBeUndefined();
    expect(extractEnglishGeneric('미지의신약정 10 mg')).toBeUndefined();
  });

  test('detects PMID and DOI identifiers without matching dates or registration numbers', () => {
    expect(hasCitationIdentifier('PMID: 12345678 참고')).toBe(true);
    expect(hasCitationIdentifier('https://pubmed.ncbi.nlm.nih.gov/87654321/')).toBe(true);
    expect(hasCitationIdentifier('10.1056/NEJMoa2024001')).toBe(true);
    expect(hasCitationIdentifier('등록번호 2405-8831, 2026-05-21, 10.5mg 투여')).toBe(false);
  });

  test('collects unique drug and reaction terms for citation audit context', () => {
    const terms = collectCitationExpectedTerms({
      suspectedDrug: 'Daratumumab',
      suspectRows: [{
        drug: '다잘렉스주 100mg/5mL (Daratumumab · IV)',
        kpicQuery: '다잘렉스주',
        dose: '1',
        doseNote: '',
        freq: '1',
        interval: '1',
        startDate: '',
        endDate: '',
        indication: '',
        meddraCode: '',
        action: '',
        rechallenge: '',
        lot: '',
      }],
      adrRows: [{
        term: '주입관련반응',
        meddra: '',
        startDate: '',
        endDate: '',
        timeNote: '',
        outcome: '',
        sae: '',
        action: '',
      }],
    });
    expect(terms).toContain('daratumumab');
    expect(terms).toContain('주입관련반응');
  });

  test('normalizes product strength, dosage form, company, and ingredient from varied notations', () => {
    expect(extractEnglishGeneric('daratumumab (OpenFDA)')).toBe('daratumumab');
    expect(extractEnglishGeneric('Daratumumab (DARZALEX)')).toBe('daratumumab');

    const a = parseDrugIdentity('타이레놀정 500밀리그램');
    const b = parseDrugIdentity('타이레놀정 500 mg (Acetaminophen)');
    expect(a.productStem).toBe(b.productStem);
    expect(a.strength).toBe('500mg');
    expect(b.strength).toBe('500mg');
    expect(a.form).toBe('tab');
    expect(b.form).toBe('tab');

    const corp = parseDrugIdentity('유한아세트아미노펜정 500밀리그램 (유한양행)');
    expect(corp.company).toBe('유한');
    expect(corp.strength).toBe('500mg');
    expect(corp.form).toBe('tab');
  });

  test('groups literature by same product first and merges ingredient evidence without conflating different companies/strengths/forms', () => {
    const groups = groupLiteratureByDrug(
      [
        {
          drug: 'Daratumumab (다잘렉스주)',
          role: '1순위 · 약학정보원(KPIC)',
          status: '국내 허가사항 기재 ✓',
          quote: 'KPIC',
          sourceLabel: 'KPIC ↗',
          url: 'https://example.com/kpic',
        },
        {
          drug: 'Daratumumab (DARZALEX)',
          role: '2순위 · FDA DailyMed',
          status: '외부 문헌 ✓',
          quote: 'DailyMed',
          sourceLabel: 'DailyMed ↗',
          url: 'https://example.com/dm',
        },
        {
          drug: 'daratumumab (OpenFDA)',
          role: '2순위 · FDA 라벨',
          status: '외부 문헌 ✓',
          quote: 'OpenFDA',
          sourceLabel: 'OpenFDA ↗',
          url: 'https://example.com/fda',
        },
      ],
      [{ drug: '다잘렉스주 100mg/5mL (Daratumumab · IV)', kpicQuery: '다잘렉스주', isSuspect: true }]
    );
    expect(groups).toHaveLength(1);
    expect(groups[0].displayTitle).toBe('다잘렉스주 100mg/5mL (Daratumumab · IV)');
    expect(groups[0].items).toHaveLength(3);
    expect(groups[0].items[0].matchKind).toBe('product');
    expect(groups[0].items[1].matchKind).toBe('ingredient');
    expect(groups[0].items[2].matchKind).toBe('ingredient');

    // 제조사·함량·제형이 다른 제품은 절대 같은 카드로 묶이지 않아야 한다.
    const distinctProducts = groupLiteratureByDrug([
      {
        drug: '유한아세트아미노펜정 500mg (유한양행)',
        role: '1순위 · 식약처 API',
        status: '확인됨',
        quote: 'Yuhan tab 500',
        sourceLabel: 'MFDS 1 ↗',
        url: 'https://example.com/1',
      },
      {
        drug: '한미아세트아미노펜정 500mg (한미약품)',
        role: '1순위 · 식약처 API',
        status: '확인됨',
        quote: 'Hanmi tab 500',
        sourceLabel: 'MFDS 2 ↗',
        url: 'https://example.com/2',
      },
      {
        drug: '타이레놀이알서방정 650mg',
        role: '1순위 · 식약처 API',
        status: '확인됨',
        quote: 'Tylenol ER 650',
        sourceLabel: 'MFDS 3 ↗',
        url: 'https://example.com/3',
      },
    ]);
    expect(distinctProducts).toHaveLength(3);
  });

  test('keeps plain vs ER/SEMI brand variants separate and identifies link-only literature placeholders', () => {
    const variants = groupLiteratureByDrug([
      {
        drug: '울트라셋정',
        role: '1순위 · 식약처 API',
        status: '실시간 확인됨 ✓',
        quote: '일반 정제 허가사항',
        sourceLabel: 'MFDS 1 ↗',
        url: 'https://example.com/u1',
      },
      {
        drug: '울트라셋 세미정',
        role: '1순위 · 식약처 API',
        status: '실시간 확인됨 ✓',
        quote: '세미 정제 허가사항',
        sourceLabel: 'MFDS 2 ↗',
        url: 'https://example.com/u2',
      },
      {
        drug: '울트라셋 이알 세미 서방정',
        role: '1순위 · 식약처 API',
        status: '실시간 확인됨 ✓',
        quote: '이알 세미 서방정 허가사항',
        sourceLabel: 'MFDS 3 ↗',
        url: 'https://example.com/u3',
      },
    ]);
    expect(variants).toHaveLength(3);

    expect(extractEnglishGeneric('ULTRACET ER SEMI tab (acetaminophen/tramadol)')).toBe('tramadol');
    expect(extractEnglishGenerics('ULTRACET ER SEMI tab (acetaminophen/tramadol)')).toEqual([
      'tramadol',
      'acetaminophen',
    ]);
    expect(extractEnglishGenerics('BrandX tab (acetaminophen/tramadol)')).toEqual([
      'tramadol',
      'acetaminophen',
    ]);
    expect(extractEnglishGenerics('복합제 (amlodipine) (valsartan)')).toEqual([
      'amlodipine',
      'valsartan',
    ]);
    expect(isLinkOnlyLiteratureItem({ status: '직접 링크 연결됨 (본문 미추출)' })).toBe(true);
    expect(isLinkOnlyLiteratureItem({ status: '허가사항 직접 확인' })).toBe(true);
    expect(isLinkOnlyLiteratureItem({ status: '외부 공신력 문헌 ✓' })).toBe(false);
  });

  test('collects primary suspected drugs first and preserves original rowIndex on secondary combo targets', () => {
    const emptyRow = {
      kpicQuery: '',
      dose: '',
      doseNote: '',
      freq: '',
      interval: '',
      startDate: '',
      endDate: '',
      indication: '',
      meddraCode: '',
      action: '',
      rechallenge: '',
      lot: '',
    };
    const comboTargets = collectCaseLiteratureTargets({
      suspectRows: [
        { ...emptyRow, drug: 'ULTRACET ER SEMI tab (acetaminophen/tramadol)', kpicQuery: '울트라셋이알세미' },
        { ...emptyRow, drug: 'Ceftriaxone 2g IV', kpicQuery: '세프트리악손' },
      ],
    });
    expect(comboTargets.map((t) => [t.genericEn, t.rowIndex])).toEqual([
      ['tramadol', 0],
      ['ceftriaxone', 1],
      ['acetaminophen', 0],
    ]);

    const manyTargets = collectCaseLiteratureTargets({
      suspectRows: [
        { ...emptyRow, drug: 'Combo1 (amlodipine/valsartan/hydrochlorothiazide)' },
        { ...emptyRow, drug: 'Combo2 (olmesartan/rosuvastatin/ezetimibe)' },
        { ...emptyRow, drug: 'Combo3 (telmisartan/amlodipine/chlorthalidone)' },
        { ...emptyRow, drug: 'Drug4 (cefazedone)' },
        { ...emptyRow, drug: 'Drug5 (vancomycin)' },
        { ...emptyRow, drug: 'Drug6 (isoniazid)' },
      ],
    });
    expect(manyTargets.length).toBeGreaterThan(8);
    expect(manyTargets.slice(0, 6).map((t) => t.genericEn)).toEqual([
      'amlodipine',
      'olmesartan',
      'telmisartan',
      'cefazedone',
      'vancomycin',
      'isoniazid',
    ]);

    const comboGroups = groupLiteratureByDrug(
      [
        {
          drug: 'acetaminophen (OpenFDA)',
          role: '2순위 · FDA 라벨',
          status: '외부 문헌 ✓',
          quote: 'acetaminophen hepatic note',
          sourceLabel: 'OpenFDA ↗',
          url: 'https://example.com/apap',
        },
      ],
      [{ drug: 'ULTRACET ER SEMI tab (acetaminophen/tramadol)', isSuspect: true }],
    );
    expect(comboGroups).toHaveLength(1);
    expect(comboGroups[0].items[0].matchKind).toBe('ingredient');
  });
});
