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
    expect(out1.opinion).not.toMatch(/[A-Za-z]{2,}/);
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
});
