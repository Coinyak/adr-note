/**
 * 공식 MedDRA 한국어/영문 LLT 사이의 범용 표기 차이를 보완한다.
 * 첫 항목은 표시명으로 우선 사용할 공식 한국어 용어다.
 * 명시된 동의어만 사용하므로 역방향 포함(무관한 용어) 매핑은 열리지 않는다.
 */
export const MEDDRA_EQUIVALENT_GROUPS: readonly (readonly string[])[] = [
  [
    '혈액 크레아틴 인산 활성 효소 증가',
    'CPK 증가',
    '크레아틴키나아제 상승',
    '크레아티닌키나아제 상승',
    'CK 상승',
    'Blood creatine phosphokinase increased',
    'Creatine phosphokinase increased',
  ],
  ['어지러움', '어지럼증', 'Dizziness'],
  ['두근거림', '심계항진', 'Palpitations'],
  ['중성구 감소증', '호중구 감소증', '호중구감소증', 'Neutropenia'],
  ['두드러기', 'Urticaria', 'Hives'],
  ['발진', 'Rash'],
  ['가려움', '소양감', '가려움증', '소양증', 'Pruritus', 'Itching'],
  ['부종', 'Oedema', 'Edema'],
];

export const CHAT_MEDDRA_SYNONYM_GROUPS: readonly (readonly string[])[] = [
  ...MEDDRA_EQUIVALENT_GROUPS,
  ['HTN', 'Hypertension', '고혈압'],
  [
    'Hyper TG',
    'HyperTG',
    'TG 상승',
    'Hypertriglyceridaemia',
    'Hypertriglyceridemia',
    'Blood triglycerides increased',
    '고중성지방혈증',
    '혈중 중성지방 증가',
  ],
  ['Dyslipidemia', 'Dyslipidaemia', 'DL', '이상지질혈증'],
  ['Fatty liver', 'Hepatic steatosis', '지방간', '간 지방증'],
  ['DM', 'T2DM', 'Diabetes mellitus', 'Type 2 diabetes mellitus', '당뇨병', '제2형 당뇨병', '당뇨'],
  ['T1DM', 'Type 1 diabetes mellitus', '제1형 당뇨병'],
  ['COPD', 'Chronic obstructive pulmonary disease', '만성 폐쇄성 폐질환', '만성폐쇄성폐질환'],
  ['Encephalitis', '뇌염'],
  ['Dysphagia', '연하 곤란', '연하곤란', '삼킴 곤란'],
  ['VF palsy', 'Vocal fold palsy', 'Vocal cord paralysis', 'Vocal cord palsy', '성대 마비', '성대마비'],
  ['Radiculopathy', '신경근병증', '신경근 병증'],
  [
    'Primary CNS lymphoma',
    'Primary central nervous system lymphoma',
    '원발성 중추신경계 림프종',
    '중추신경계 림프종',
  ],
  [
    'Neuro-Behcet disease',
    'Neuro-Behcet',
    'neuroBehcet ds',
    'Behcet syndrome',
    '베체트병',
    '신경 베체트병',
  ],
  [
    'Coronary atherosclerosis',
    'CAD',
    'Arteriosclerosis coronary artery',
    'Coronary artery disease',
    '관상동맥 죽상경화증',
    '관상동맥 동맥경화증',
  ],
  [
    'Carotid atherosclerosis',
    'Carotid arteriosclerosis',
    'Carotid artery atherosclerosis',
    '경동맥 동맥경화증',
    '경동맥 죽상경화증',
  ],
  [
    '다리 부종',
    '하지 부종',
    'Leg edema',
    'Leg oedema',
    'Oedema peripheral',
    'Peripheral swelling',
    '말초 부종',
  ],
  ['CKD', 'Chronic kidney disease', '만성 신장 질환', '만성 콩팥병'],
  ['AKI', 'Acute kidney injury', '급성 신장 손상'],
  ['AF', 'Atrial fibrillation', '심방 세동'],
  ['CHF', 'Cardiac failure', 'Heart failure', '심부전'],
  ['MI', 'Myocardial infarction', '심근 경색증', '심근경색'],
  ['GERD', 'Gastrooesophageal reflux disease', 'Gastroesophageal reflux disease', '위식도 역류 질환'],
  ['UTI', 'Urinary tract infection', '요로 감염'],
  ['DILI', 'Drug-induced liver injury', '약물 유도 간 손상'],
  ['SJS', 'Stevens-Johnson syndrome', '스티븐스-존슨 증후군'],
  ['TEN', 'Toxic epidermal necrolysis', '독성 표피 괴사 용해'],
  ['DRESS', 'Drug reaction with eosinophilia and systemic symptoms'],
  ['Anemia', 'Anaemia', '빈혈'],
  ['Diarrhea', 'Diarrhoea', '설사'],
  ['Hemorrhage', 'Haemorrhage', '출혈'],
  ['Fever', 'Pyrexia', '발열'],
];

/**
 * 임상 약어·동음이의어 중 공식 한국어 LLT가 임상 의도와 다른 경우 우선 추천할 표준 용어 키.
 * 예: "당뇨"는 LLT에 요당(Glycosuria)으로 등재되어 있어 당뇨병(Diabetes mellitus)을 우선 제시하고 요당은 다른 후보로 둔다.
 */
export const CHAT_MEDDRA_PREFERRED_OVER_LITERAL: Record<string, readonly string[]> = {
  당뇨: ['당뇨병', 'diabetesmellitus'],
};
