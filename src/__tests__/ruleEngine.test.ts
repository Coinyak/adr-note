import { describe, expect, test } from 'vitest';
import {
  KAERS_DRUG_ACTIONS,
  KAERS_OUTCOMES,
  KAERS_RECHALLENGE_OPTS,
  KAERS_SAE_OPTS,
  kpicUrl,
} from '../constants/kaers';
import {
  applySafeAbbrText,
  buildLocalProseOpinion,
  detectForbiddenAbbrsLocal,
  formatDateDigits,
  formatMeddraKoCode,
  isClinicalWorkRequest,
  parsePatientMetaFromText,
  rebuildCaseTexts,
} from '../utils/ruleEngine';
import { classifyChatIntent } from '../utils/chatPrompt';
import type { AdrCase, ReportConfig } from '../types/adr';

test('본문의 체중은 단일 값일 때 빈 환자 정보에 채운다', () => {
  expect(parsePatientMetaFromText('체중 68 kg', [])).toContainEqual({ k: '체중', v: '68 kg' });
  expect(parsePatientMetaFromText('체중 60 kg, weight 60.0 kg', [])).toContainEqual({ k: '체중', v: '60 kg' });
  expect(parsePatientMetaFromText('체중 68 kg, 이후 체중 70 kg', [])).not.toContainEqual({ k: '체중', v: '68 kg' });
  expect(parsePatientMetaFromText('체중 68 kg', [{ k: '체중', v: '70 kg' }])).toContainEqual({ k: '체중', v: '70 kg' });
});

const baseConfig: ReportConfig = {
  sections: {
    patient: true,
    adr: true,
    detail: true,
    opinion: true,
    suspect: true,
    concom: true,
    refs: true,
  },
  showRegNo: false,
  detailStyle: 'timeline',
  evalTools: { who: true, kor: false, naranjo: false, ctcae: true },
  opinionParts: {
    clinical: true,
    concomDiff: true,
    literature: true,
    causality: true,
    severity: false,
    rechallenge: false,
  },
  ending: 'concise',
  customRules: [],
  evaluationProfiles: [],
};

const sampleCase: AdrCase = {
  id: 'c1',
  dateSort: '2026-05-22',
  dateBadge: '05/21',
  shortLabel: '박OO · Daratumumab IRR',
  patientName: '박OO',
  regNo: '2405-8831',
  sexAge: '여/59세',
  dept: '혈액내과',
  dx: '다발성골수종',
  isBlank: false,
  showMeta: true,
  showOpinion: true,
  meta: [],
  suspectedDrug: 'Daratumumab',
  severityRank: 3,
  title: '테스트',
  rawEmr: '',
  adrRows: [],
  suspectRows: [],
  concomRows: [],
  detailTimeline: () => '타임라인',
  detailProse: () => '서술형',
  opinionPartsText: {
    clinical: 'Daratumumab 주입 후 발생해 시간적 선후관계가 타당함',
    concomDiff: 'Bortezomib 대비 주 의심약물로 판단함',
    literature: '약학정보원(KPIC) 및 FDA DailyMed 기준 IRR 37%가 확립되어 있음',
    severity: 'CTCAE G3에 해당함',
    rechallenge: '재투여 완료됨',
  },
  detail: '',
  opinion: '',
  fixes: [],
  evalSummary: {
    who: 'Probable (상당히 확실함)',
    kor: '9점 (Probable)',
    naranjo: '6점 (Probable)',
    ctcae: 'CTCAE G3',
    conditions: [],
    kaersBox: '',
    emrBox: '',
    doubts: [],
  },
  timeline: [],
  evidence: [],
  meddra: [],
};

describe('KAERS constants & rule engine', () => {
  test('provides exact official KAERS/E2B(R3) dropdown values', () => {
    expect(KAERS_DRUG_ACTIONS).toEqual([
      '투여중지',
      '용량감소',
      '용량증가',
      '용량변경없음',
      '알 수 없음',
      '해당사항 없음',
    ]);
    expect(KAERS_RECHALLENGE_OPTS).toEqual([
      '재투여함 - 이상사례 재발',
      '재투여함 - 재발 안됨',
      '재투여함 - 결과 모름',
      '재투여하지 않음',
      '모름',
    ]);
    expect(KAERS_OUTCOMES).toContain('회복되지 않음');
    expect(KAERS_SAE_OPTS).toContain('중대 (의학적으로 중요)');
  });

  test('resolves direct health.kr product detail links and formats MedDRA as 한글(숫자)', () => {
    expect(kpicUrl('다잘렉스주')).toBe('https://www.health.kr/drug/2017110300001');
    expect(kpicUrl('미등록신약')).toContain('nedrug.mfds.go.kr/searchDrug?itemName=');
    expect(formatMeddraKoCode('주입관련반응', '10051792')).toBe('주입관련반응(10051792)');
    expect(formatMeddraKoCode('주입관련반응(10051792)', '10051792')).toBe('주입관련반응(10051792)');
    expect(formatMeddraKoCode('발진', '발진 (10037844)')).toBe('발진(10037844)');
    expect(formatMeddraKoCode('가려움증', '발진 (10037844)')).toBe('가려움증 · 발진(10037844)');
  });

  test('formats YYYY-MM-DD numeric mask dates and extracts patient metadata', () => {
    expect(formatDateDigits('20260521')).toBe('2026-05-21');
    expect(formatDateDigits('2026-05')).toBe('2026-05');
    const meta = parsePatientMetaFromText('박OO (2405-8831) 59세 여성 2026년 5월 21일', []);
    expect(meta.find((m) => m.k === '성명')?.v).toBe('박OO');
    expect(meta.find((m) => m.k === '등록번호')?.v).toBe('2405-8831');
    expect(meta.find((m) => m.k === '성별/연령')?.v).toBe('여/59세');

    const unknownSex = parsePatientMetaFromText('김OO 44세 재투여 여부 확인 필요', []);
    expect(unknownSex.find((m) => m.k === '성별/연령')?.v).toBe('44세');

    const fullEmrMeta = parsePatientMetaFromText(
      '[입원/외래 경과기록 - 신장내과]\n환자: 이OO (등록번호 2611-4420), 남/72세\n주진단: 만성신장질환 3기, 통풍\n2026-11-15 발진 발생',
      []
    );
    expect(fullEmrMeta.find((m) => m.k === '성명')?.v).toBe('이OO');
    expect(fullEmrMeta.find((m) => m.k === '등록번호')?.v).toBe('2611-4420');
    expect(fullEmrMeta.find((m) => m.k === '성별/연령')?.v).toBe('남/72세');
    expect(fullEmrMeta.find((m) => m.k === '진료과')?.v).toBe('신장내과');
    expect(fullEmrMeta.find((m) => m.k === '주진단')?.v).toContain('만성신장질환');
    expect(fullEmrMeta.find((m) => m.k === '증상발현일')?.v).toBe('2026-11-15');
  });

  test('detects KOPS forbidden abbreviations cleanly including decimal doses', () => {
    const warns = detectForbiddenAbbrsLocal('Insulin 10 U QD, 5.0mg, .25mg');
    expect(warns.map((w) => w.orig)).toEqual(expect.arrayContaining(['10 U', 'QD', '5.0mg', '.25mg']));

    const leadDec = detectForbiddenAbbrsLocal('Insulin .5 U SC');
    expect(leadDec.find((w) => w.orig === '.5 U')?.safe).toBe('0.5 Unit');
    expect(applySafeAbbrText('Insulin .5 U SC', '.5 U', '0.5 Unit')).toBe('Insulin 0.5 Unit SC');

    const midDec = detectForbiddenAbbrsLocal('Insulin 2.5 U SC');
    expect(midDec.find((w) => w.orig === '2.5 U')?.safe).toBe('2.5 Unit');
    expect(applySafeAbbrText('Insulin 2.5 U SC', '2.5 U', '2.5 Unit')).toBe('Insulin 2.5 Unit SC');
  });

  test('applies safe word-boundary KOPS replacement without corrupting CALCIUM or 10 Unit', () => {
    const text = 'CALCIUM 500mg IU 및 10 U 10 Unit';
    expect(applySafeAbbrText(text, 'IU', 'International Unit')).toBe('CALCIUM 500mg International Unit 및 10 U 10 Unit');
    expect(applySafeAbbrText(text, '10 U', '10 Unit')).toBe('CALCIUM 500mg IU 및 10 Unit 10 Unit');
  });

  test('matches compact U and dotted q.d./q.o.d. with Rust parity and avoids false positives', () => {
    const text = 'Insulin 10U, 10 u, .5U, 2.5 U SC q.d. 및 Q.D. 또는 qd q.o.d. qod 투여';
    const warns = detectForbiddenAbbrsLocal(text);
    const origs = warns.map((w) => w.orig);
    expect(origs).toEqual(expect.arrayContaining(['10U', '10 u', '.5U', '2.5 U', 'q.d.', 'Q.D.', 'qd', 'q.o.d.', 'qod']));
    expect(warns.find((w) => w.orig === '.5U')?.safe).toBe('0.5 Unit');
    expect(applySafeAbbrText('Insulin 10U q.d. 투여', '10U', '10 Unit')).toBe('Insulin 10 Unit q.d. 투여');
    expect(applySafeAbbrText('Insulin 10U q.d. 투여', 'q.d.', '1일 1회(매일)')).toBe('Insulin 10U 1일 1회(매일) 투여');
    expect(applySafeAbbrText('Insulin q.o.d. 투여', 'q.o.d.', '격일(2일 1회)')).toBe('Insulin 격일(2일 1회) 투여');
    expect(applySafeAbbrText('Insulin 2.5U and .5U', '.5U', '0.5 Unit')).toBe('Insulin 2.5U and 0.5 Unit');
    expect(applySafeAbbrText('Insulin .5U; 2.5U; 코드 A.5U', '.5U', '0.5 Unit')).toBe('Insulin 0.5 Unit; 2.5U; 코드 A.5U');
    expect(applySafeAbbrText('약 A q.d, 약 B q.d.s', 'q.d', '1일 1회(매일)')).toBe('약 A 1일 1회(매일), 약 B q.d.s');
    expect(applySafeAbbrText('약 A q.d/PRN', 'q.d', '1일 1회(매일)')).toBe('약 A 1일 1회(매일)/PRN');
    expect(detectForbiddenAbbrsLocal('q.d..SC q.o.d..SC q.d/PRN').map((w) => w.orig)).toEqual(
      expect.arrayContaining(['q.d.', 'q.o.d.', 'q.d']),
    );
    expect(detectForbiddenAbbrsLocal('２U')).toEqual([]);

    const safe = 'Amlodipine 5mg 1일 1회, 0.25mg 경구 복용, IV 10 Unit, 10u/L, 50ug, 50mcg, eqd, squad, q.d.s, e.q.d.';
    expect(detectForbiddenAbbrsLocal(safe)).toEqual([]);
  });

  test('ignores lab concentration units such as 1.0 mg/dL and .5 mg/dL while keeping slash protection and real single doses', () => {
    const labs = 'Cr 1.0 mg/dL, Cr 1.0 mg / dL, Cr 1.0mg/dL, Cr .5 mg/dL, Cr .5 mg / dL, Cr .5mg/dL, Hb 12.0 g/dL, Level 5.0 mcg/mL, Level .25 mcg/mL, Conc 2.0 mg/L, 1.0 µg/mL';
    expect(detectForbiddenAbbrsLocal(labs)).toEqual([]);

    const mixed = 'Cr 1.0 mg/dL, Cr 1.0 mg / dL, 약 1.0 mg/kg 및 Morphine 1.0 mg QD';
    const warns = detectForbiddenAbbrsLocal(mixed);
    expect(warns.map((w) => w.orig)).toEqual(['QD', '1.0 mg']);
    expect(applySafeAbbrText(mixed, '1.0 mg', '1mg')).toBe('Cr 1.0 mg/dL, Cr 1.0 mg / dL, 약 1.0 mg/kg 및 Morphine 1mg QD');
    expect(applySafeAbbrText(mixed, 'QD', '1일 1회(매일)')).toBe('Cr 1.0 mg/dL, Cr 1.0 mg / dL, 약 1.0 mg/kg 및 Morphine 1.0 mg 1일 1회(매일)');

    const leadingMixed = 'Cr .5 mg/dL, Cr .5 mg / dL, 약 .5 mg/kg 및 Digoxin .5 mg';
    expect(detectForbiddenAbbrsLocal(leadingMixed).map((w) => w.orig)).toEqual(['.5 mg']);
    expect(applySafeAbbrText(leadingMixed, '.5 mg', '0.5 mg')).toBe('Cr .5 mg/dL, Cr .5 mg / dL, 약 .5 mg/kg 및 Digoxin 0.5 mg');

    expect(detectForbiddenAbbrsLocal('약 1.0 mg/kg').map((w) => w.orig)).toEqual(['1.0 mg']);
    expect(applySafeAbbrText('약 1.0 mg/kg', '1.0 mg', '1mg')).toBe('약 1.0 mg/kg');
    expect(detectForbiddenAbbrsLocal('약 1.0 mg/day').map((w) => w.orig)).toEqual(['1.0 mg']);
    expect(applySafeAbbrText('약 1.0 mg/day', '1.0 mg', '1mg')).toBe('약 1.0 mg/day');
    expect(detectForbiddenAbbrsLocal('약 1.0 mg\n/ dL').map((w) => w.orig)).toEqual(['1.0 mg']);
  });

  test('applies WHO-UMC hiding, polite style, and English removal idempotently', () => {
    const cfg: ReportConfig = {
      ...baseConfig,
      customRules: [
        { id: 'r1', text: "WHO-UMC로 평가하되 'WHO-UMC' 단어는 언급하지 마라", enabled: true },
        { id: 'r2', text: '검토의견은 존댓말로 작성해라', enabled: true },
        { id: 'r3', text: '영문 병기는 제외하고 한글로만 작성해라', enabled: true },
      ],
    };
    const out1 = rebuildCaseTexts({ ...sampleCase }, cfg, true);
    expect(out1.opinion).not.toContain('WHO-UMC');
    // 의약품명·고유명사는 영문 제외 설정에서도 보존하고, 일반 영문 약어만 한글로 바꾼다.
    expect(out1.opinion).toContain('Daratumumab');
    expect(out1.opinion).toContain('Bortezomib');
    expect(out1.opinion).not.toContain('IRR');
    expect(out1.opinion).not.toContain('CTCAE');
    expect(out1.opinion).not.toContain('약학정보원(약학정보원)');
    expect(out1.opinion).toContain('타당합니다.');

    // Deleting rule 3 keeps rule 1 & 2 active cleanly
    const cfgAfterDelete: ReportConfig = {
      ...cfg,
      customRules: cfg.customRules.slice(0, 2),
    };
    const out2 = rebuildCaseTexts(out1, cfgAfterDelete, true);
    expect(out2.opinion).not.toContain('WHO-UMC');
    expect(out2.opinion).toContain('Daratumumab');
    expect(out2.opinion).toContain('타당합니다.');

    // Preserves clinical doses/units & percentages when hideEnglish is enabled
    const doseCase: AdrCase = {
      ...sampleCase,
      opinionPartsText: {
        ...sampleCase.opinionPartsText!,
        clinical: '초회 5 mg 및 유지 (5 mg) 투여 후 발생률 37% 확인 (Probable)',
      },
    };
    const outDose = rebuildCaseTexts(doseCase, cfg, true);
    expect(outDose.opinion).toContain('5 mg');
    expect(outDose.opinion).toContain('(5 mg)');
    expect(outDose.opinion).toContain('37%');
    expect(outDose.opinion).not.toContain('Probable');
  });

  test('distinguishes casual greetings, clinical questions, and report work requests', () => {
    expect(isClinicalWorkRequest('하이', [])).toBe(false);
    expect(isClinicalWorkRequest('안녕하세요', [])).toBe(false);
    expect(isClinicalWorkRequest('Daratumumab 이상반응 검토해줘', [])).toBe(true);
    expect(isClinicalWorkRequest('정리해줘', ['파일: emr.txt'])).toBe(true);

    expect(classifyChatIntent('안녕', [])).toBe('casual');
    expect(classifyChatIntent('하이', [])).toBe('casual');
    expect(classifyChatIntent('와파린 출혈 부작용 빈도 알려줘', [])).toBe('question');
    expect(classifyChatIntent('EMR 정리해서 보고서 작성해줘', [])).toBe('report');
    expect(classifyChatIntent('정리해줘', ['파일: emr.txt'])).toBe('report');
  });

  test('extracts unsuffixed age after sex, 작성과 department, and A] block diagnosis without vital false positives', () => {
    const meta = parsePatientMetaFromText(
      [
        '환자명 : 합성환자 남성 72',
        '작성과: 순환기내과',
        'Assessment & Plan',
        'A]',
        '#. 합성 협심증',
        'SBP : 58, NRS : 4, Xience-sky 3.0(48)',
      ].join('\n'),
      [],
    );
    expect(meta.find((m) => m.k === '성명')?.v).toBe('합성환자');
    expect(meta.find((m) => m.k === '성별/연령')?.v).toBe('남/72세');
    expect(meta.find((m) => m.k === '진료과')?.v).toBe('순환기내과');
    expect(meta.find((m) => m.k === '주진단')?.v).toBe('합성 협심증');
  });

  test('buildLocalProseOpinion writes cohesive flowing prose without bullet points and honors polite/hideWho rules', () => {
    const syntheticReviewCase: AdrCase = {
      ...sampleCase,
      detailTimeline: undefined,
      detailProse: undefined,
      opinionPartsText: undefined,
      opinion: '',
      adrRows: [
        { term: '저혈압', meddra: '', startDate: '2026-11-25', endDate: '2026-11-25', timeNote: '', outcome: '회복됨', sae: '비중대', action: '약물 중단' },
        { term: '오심', meddra: '', startDate: '2026-11-25', endDate: '2026-11-25', timeNote: '', outcome: '회복됨', sae: '비중대', action: '처치' },
      ],
      suspectRows: [
        {
          drug: '합성진통주 50mg/1ml (SyntheticTramadol)',
          kpicQuery: '합성진통주',
          dose: '1',
          doseNote: '50mg',
          freq: '1',
          interval: '1',
          startDate: '2026-11-25',
          endDate: '2026-11-25',
          indication: '통증',
          meddraCode: '',
          action: '투여중지',
          rechallenge: '재투여하지 않음',
          lot: '',
        },
      ],
      concomRows: [
        {
          drug: '합성항구토주 10mg/2ml (SyntheticMetoclopramide)',
          kpicQuery: '합성항구토주',
          dose: '1',
          doseNote: '10mg',
          freq: '1',
          interval: '1',
          startDate: '2026-11-25',
          endDate: '2026-11-25',
          indication: '오심',
          meddraCode: '',
          action: '용량변경없음',
          note: '',
        },
      ],
      evalSummary: {
        who: 'Probable (상당히 확실함)',
        kor: '7점 (Probable)',
        naranjo: '4점 (Possible)',
        ctcae: 'CTCAE 미평가 · 비중대',
        conditions: [],
        kaersBox: '-',
        emrBox: 'EMR 이상반응 알레르기 등록 권고',
        doubts: [],
      },
    };
    const prose = buildLocalProseOpinion(syntheticReviewCase, {
      ...baseConfig,
      ending: 'polite',
      opinionParts: { clinical: true, concomDiff: true, literature: true, causality: true, severity: true, rechallenge: true },
    });
    expect(prose).not.toMatch(/(?:^|\n)\s*[•-]/);
    expect(prose).toContain('합성진통주 50mg/1ml (SyntheticTramadol)');
    expect(prose).toContain('저혈압·오심');
    expect(prose).toContain('합성항구토주 10mg/2ml (SyntheticMetoclopramide)');
    expect(prose).toContain('평가합니다.');
    expect(prose).not.toContain('\n');

    const hiddenWho = buildLocalProseOpinion(syntheticReviewCase, {
      ...baseConfig,
      customRules: [{ id: 'w1', text: "WHO-UMC 단어는 언급하지 마라", enabled: true }],
    });
    expect(hiddenWho).not.toContain('WHO-UMC');

    const shortSummaryOpinion = buildLocalProseOpinion(syntheticReviewCase, {
      ...baseConfig,
      ending: 'polite',
      customRules: [{ id: 's1', text: '검토의견은 핵심만 쓰고 마지막에 등급을 적어 주세요.', enabled: true }],
    });
    expect(shortSummaryOpinion).toContain("WHO-UMC 'Probable'");
    expect(shortSummaryOpinion).toContain('평가합니다.');
  });
});
