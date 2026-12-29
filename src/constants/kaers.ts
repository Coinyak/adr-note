export const KAERS_OUTCOMES = [
  '회복됨',
  '회복중',
  '회복되지 않음',
  '회복되었으나 후유증 남음',
  '치명적(사망)',
  '알 수 없음',
];

export const KAERS_SAE_OPTS = [
  '비중대',
  '중대 (입원/연장)',
  '중대 (의학적으로 중요)',
  '중대 (생명위협)',
  '중대 (사망)',
  '중대 (장애/기능저하)',
  '중대 (선천적 기형)',
];

export const KAERS_DRUG_ACTIONS = [
  '투여중지',
  '용량감소',
  '용량증가',
  '용량변경없음',
  '알 수 없음',
  '해당사항 없음',
];

export const KAERS_RECHALLENGE_OPTS = [
  '재투여함 - 이상사례 재발',
  '재투여함 - 재발 안됨',
  '재투여함 - 결과 모름',
  '재투여하지 않음',
  '모름',
];

/** AI에게 보여 주는 선택지. 표의 선택 목록·응답 변환과 같은 상수에서 만들어 서로 어긋나지 않게 한다. */
export const KAERS_CHOICES = {
  outcome: KAERS_OUTCOMES.join('|'),
  sae: KAERS_SAE_OPTS.join('|'),
  action: KAERS_DRUG_ACTIONS.join('|'),
  rechallenge: KAERS_RECHALLENGE_OPTS.join('|'),
};

/** 짧은 기록과 긴 기록의 리뷰가 함께 쓰는 조치 칸의 뜻. */
export const SUSPECT_ACTION_MEANING = '의심약 조치는 이상반응이 생긴 뒤 그 약을 어떻게 했는지다. 같은 용량으로 계속 썼으면 용량변경없음, 어떻게 했는지 기록이 없을 때만 알 수 없음이다.';

/** 긴 원문의 표 추출과 재작성 요청이 함께 쓰는 선택값 규칙. */
export const KAERS_VALUE_RULE = [
  '- 아래 칸에는 선택지 하나만 글자 그대로 쓴다. 이유나 경과 설명은 이 칸에 섞지 않고 note나 clinicalReasoning에 적는다.',
  `  · adrRows.outcome: ${KAERS_CHOICES.outcome}`,
  `  · adrRows.sae: ${KAERS_CHOICES.sae}`,
  `  · suspectRows.action, concomRows.action: ${KAERS_CHOICES.action}`,
  `    ${SUSPECT_ACTION_MEANING}`,
  `  · suspectRows.rechallenge: ${KAERS_CHOICES.rechallenge}`,
  '- adrRows.action은 이상반응에 한 처치(투여한 치료약 등)를 원문대로 적는 서술 칸이므로 위 선택지를 쓰지 않는다. 의심약 중단은 suspectRows.action에 적는다.',
  '- 원문에서 확인되지 않으면 outcome과 action은 "알 수 없음", rechallenge는 "모름", sae는 빈 문자열로 둔다. 재투여했지만 재발 여부가 기록되지 않았으면 "재투여함 - 결과 모름"으로 쓴다.',
  '- 전처치(항히스타민제·스테로이드 등 선투여) 후 같은 의심약을 다시 투여한 기록도 재투여로 본다. 재투여 후 재발이 없으면 "재투여함 - 재발 안됨", 재발하면 "재투여함 - 이상사례 재발", 결과 기록이 없으면 "재투여함 - 결과 모름"을 선택하고, 전처치 여부와 경과는 상세내용과 검토의견에 적는다. suspectRows.rechallenge, 한국형 7번, Naranjo 4번, 검토의견이 같은 사실을 가리키게 맞춘다.',
].join('\n');

export const QUICK_RULE_CHIPS = [
  "WHO-UMC로 평가하되 'WHO-UMC' 단어는 언급하지 마라",
  '검토의견은 존댓말로 작성해라',
  '검토의견은 2문장 이내로 간결하게 요약해라',
  '영문 병기는 제외하고 한글로만 작성해라',
];

const KPIC_DIRECT_URLS: Array<{ keys: string[]; url: string }> = [
  { keys: ['다잘렉스', 'daratumumab', 'darzalex'], url: 'https://www.health.kr/drug/2017110300001' },
  { keys: ['벨케이드', 'bortezomib', 'velcade'], url: 'https://www.health.kr/drug/A11AOOOOO5111' },
  { keys: ['덱사메타손', 'dexamethasone'], url: 'https://www.health.kr/drug-info/ingredient/I000829' },
  { keys: ['노바스크', '암로디핀', 'amlodipine'], url: 'https://www.health.kr/drug/A11ABBBBB0949' },
  { keys: ['피라진아미드', 'pyrazinamide'], url: 'https://www.health.kr/drug/A11A0450A0294' },
  { keys: ['리팜핀', '리팜피신', 'rifampin', 'rifampicin'], url: 'https://www.health.kr/drug/A11A0450A0276' },
  { keys: ['마이암부톨', '에탐부톨', 'ethambutol'], url: 'https://www.health.kr/drug/A11A0450A0151' },
  { keys: ['페치딘', '페티딘', 'pethidine', 'meperidine'], url: 'https://www.health.kr/drug/A11ADDDDD0156' },
  { keys: ['나로핀', '로피바카인', 'ropivacaine', 'naropin'], url: 'https://www.health.kr/drug/A11ACCCCC0543' },
];

export function kpicUrl(q: string): string {
  const s = (q || '').toLowerCase();
  const hit = KPIC_DIRECT_URLS.find((item) => item.keys.some((k) => s.includes(k)));
  if (hit) return hit.url;
  const clean = (q || '').replace(/\(.*?\)/g, '').trim().split(/\s+/)[0] || '';
  return clean
    ? `https://nedrug.mfds.go.kr/searchDrug?itemName=${encodeURIComponent(clean)}`
    : 'https://www.health.kr/drug-info/ingredient';
}

export const BUILTIN_TERM_PACKS = [
  {
    id: 'kostom',
    name: 'KOSTOM · SNOMED CT 한국판',
    org: '보건복지부 · 한국보건의료정보원 (HINS)',
    url: 'https://www.hins.or.kr',
    desc: '진단·증상·시술·검사 표준 용어 및 SNOMED CT 한국어 연계',
    enabled: true,
  },
  {
    id: 'kcd9',
    name: 'KCD-9 상병마스터',
    org: '통계청 KOICD · 건강보험심사평가원',
    url: 'https://www.koicd.kr',
    desc: '공식 한글·영문 기저질환명 및 상병코드 표준 매핑',
    enabled: true,
  },
  {
    id: 'mfds',
    name: '식약처 · KIDS 의약품안전용어',
    org: '식약처 의약품안전나라 · 한국의약품안전관리원',
    url: 'https://nedrug.mfds.go.kr',
    desc: '성분명·제형·투여경로·MedDRA 연계 이상사례 표준 용어',
    enabled: true,
  },
  {
    id: 'emr_abbr',
    name: '표준 임상 · EMR 약어 사전',
    org: '의협 · 약학정보원 · 병원약학',
    url: 'https://www.health.kr',
    desc: '투여경로·활력징후·혈액검사·ADR 약어 자동 인식 및 오탐 방지',
    enabled: true,
  },
  {
    id: 'kops_dnu',
    name: 'KOPS · ISMP 오류 유발 금지약어',
    org: '환자안전보고학습시스템 · 인증원',
    url: 'https://www.kops.or.kr',
    desc: 'U·IU·QD·QOD·MSO4·후행/선행 영 소수점 등 투약오류 위험 약어 경고',
    enabled: true,
  },
];

export const BUILTIN_MEDICAL_TERMS = [
  { term: 'IV', full: 'Intravenous', ko: '정맥내 투여', cat: '투여·용법', source: 'KOSTOM · EMR 표준' },
  { term: 'SC', full: 'Subcutaneous', ko: '피하 주사', cat: '투여·용법', source: 'KOSTOM · EMR 표준' },
  { term: 'PO', full: 'Per os (Oral)', ko: '경구 투여', cat: '투여·용법', source: 'KOSTOM · EMR 표준' },
  { term: 'PCA', full: 'Patient-Controlled Analgesia', ko: '통증자가조절기', cat: '투여·용법', source: 'EMR 표준 약어' },
  { term: 'N/S', full: 'Normal Saline (0.9% NaCl)', ko: '생리식염수 수액', cat: '투여·용법', source: '병원약학 · KPIC' },
  { term: 'BP', full: 'Blood Pressure', ko: '혈압 (수축기/이완기)', cat: '검사·활력징후', source: 'KOSTOM · EMR 표준' },
  { term: 'AST', full: 'Aspartate Aminotransferase', ko: '아스파르테이트 아미노전이효소', cat: '검사·활력징후', source: 'KOSTOM · LOINC' },
  { term: 'ALT', full: 'Alanine Aminotransferase', ko: '알라닌 아미노전이효소', cat: '검사·활력징후', source: 'KOSTOM · LOINC' },
  { term: 'T.Bil', full: 'Total Bilirubin', ko: '총 빌리루빈', cat: '검사·활력징후', source: 'KOSTOM · EMR 표준' },
  { term: 'IRR', full: 'Infusion-Related Reaction', ko: '주입관련반응(10051792)', cat: '임상·ADR', source: '식약처 · MedDRA' },
  { term: 'DILI', full: 'Drug-Induced Liver Injury', ko: '약인성 간손상(10072268)', cat: '임상·ADR', source: 'KCD-9 · KIDS' },
  { term: 'SAE', full: 'Serious Adverse Event', ko: '중대한 이상사례', cat: '임상·ADR', source: '식약처 의약품안전용어' },
  { term: 'KAERS', full: 'Korea Adverse Event Reporting System', ko: '의약품이상사례보고시스템', cat: '임상·ADR', source: 'KIDS 공식' },
  { term: 'CTX', full: 'Ceftriaxone', ko: '세프트리악손 (3세대 세팔로스포린)', cat: '임상·ADR', source: '병원약학 · EMR 약어' },
  { term: 'NKDA', full: 'No Known Drug Allergies', ko: '알려진 약물 알레르기 없음', cat: '임상·ADR', source: 'EMR 표준 약어' },
  { term: 'CDI', full: 'Clostridioides difficile Infection', ko: '클로스트리디오이데스 디피실레 감염', cat: '임상·ADR', source: 'KCD-9 · KIDS' },
  { term: 'MICU', full: 'Medical Intensive Care Unit', ko: '내과 중환자실', cat: '기관·부서', source: 'EMR 표준 약어' },
  { term: 'AKI', full: 'Acute Kidney Injury', ko: '급성 신손상', cat: '임상·ADR', source: 'KDIGO · KOSTOM' },
  { term: 'HSR', full: 'Hypersensitivity Reaction', ko: '과민반응', cat: '임상·ADR', source: '식약처 · MedDRA' },
];

export const WHO_OFFICIAL_CATS = [
  {
    key: 'Certain',
    title: '확실함 (Certain)',
    items: [
      '의약품 등의 투여, 사용과의 인과관계 타당',
      '다른 의약품이나 수반질환으로 설명할 수 없음',
      '의약품 투여중단 시 임상적으로 합당한 반응',
      '의약품 재투여 시 양성반응으로 약물학적 또는 현상학적으로 결정적 사례',
    ],
  },
  {
    key: 'Probable',
    title: '상당히 확실함 (Probable/likely)',
    items: [
      '의약품 등의 투여, 사용과의 인과관계 타당',
      '다른 의약품이나 수반질환의 가능성 적음',
      '의약품 투여중단 시 임상적으로 합당한 반응',
      '의약품의 재투여 정보 없음 (또는 전처치 후 무증상)',
    ],
  },
  {
    key: 'Possible',
    title: '가능함 (Possible)',
    items: [
      '의약품 등의 투여, 사용과의 인과관계 타당',
      '다른 의약품이나 수반질환에 의한 것으로 설명할 수 있음',
      '의약품 투여중단에 대한 정보가 부족하거나 불분명함',
    ],
  },
  {
    key: 'Unlikely',
    title: '가능성 적음 (Unlikely)',
    items: [
      '의약품 등의 투여, 사용과의 인과관계가 있을 것 같지 않은 일시적 사례',
      '다른 의약품이나 수반질환에 의한 것으로 타당한 설명이 가능함',
    ],
  },
  {
    key: 'Conditional',
    title: '평가곤란 (Conditional/unclassified)',
    items: [
      '비정상적 사례 또는 실험치',
      '적정한 평가를 위해 더 많은 자료가 필요하거나 추가 자료를 검토 중인 경우',
    ],
  },
  {
    key: 'Unassessable',
    title: '평가불가 (Unassessable/unclassifiable)',
    items: [
      '정보가 불충분하거나 상충되어 판단할 수 없고, 자료를 보완하거나 확인할 수 없는 경우',
    ],
  },
];
