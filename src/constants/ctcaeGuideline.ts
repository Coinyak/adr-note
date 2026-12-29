import { saeKind } from '../utils/kaersValues';
export const CTCAE_VERSION = 'v6.0';
export const CTCAE_RELEASE_DATE = '2025-07-22';
export const CTCAE_MEDDRA_VERSION = 'MedDRA v28.0';
export const CTCAE_VERSION_LABEL = 'CTCAE v6.0 (2025.07)';
export const CTCAE_OFFICIAL_URL = 'https://ctep.cancer.gov/protocoldevelopment/electronic_applications/ctc.htm';

export interface CtcaeGradeGuideline {
  grade: 1 | 2 | 3 | 4 | 5;
  label: string;
  englishLabel: string;
  definition: string;
  summary: string;
}

export const CTCAE_V6_GENERAL_GRADES: ReadonlyArray<CtcaeGradeGuideline> = [
  {
    grade: 1,
    label: 'Grade 1 (경증)',
    englishLabel: 'Mild',
    definition: '무증상 또는 경미한 증상; 임상적·진단적 관찰만 필요하며 치료적 중재 불필요',
    summary: 'Asymptomatic or mild symptoms; clinical or diagnostic observations only; intervention not indicated.',
  },
  {
    grade: 2,
    label: 'Grade 2 (중등증)',
    englishLabel: 'Moderate',
    definition: '최소·국소적 또는 비침습적 중재 필요; 수단적 일상생활(IADL) 제한(소아는 연령별 일상활동 경도~중등도 영향)',
    summary: 'Minimal, local or noninvasive intervention indicated; limiting age-appropriate instrumental ADL.',
  },
  {
    grade: 3,
    label: 'Grade 3 (중증)',
    englishLabel: 'Severe or Medically Significant',
    definition: '중증 또는 의학적으로 중요하나 즉각 생명을 위협하지 않음; 입원 또는 입원기간 연장 필요; 장애; 자기관리 ADL 제한(소아는 심한 영향)',
    summary: 'Severe or medically significant but not immediately life-threatening; hospitalization or prolongation indicated; limiting self-care ADL.',
  },
  {
    grade: 4,
    label: 'Grade 4 (생명 위협)',
    englishLabel: 'Life-Threatening',
    definition: '생명을 위협하는 결과; 긴급한 생명유지 중재 필요',
    summary: 'Life-threatening consequences; urgent intervention indicated.',
  },
  {
    grade: 5,
    label: 'Grade 5 (사망)',
    englishLabel: 'Death',
    definition: '이상사례와 관련된 사망',
    summary: 'Death related to AE.',
  },
];

export const CTCAE_V6_KEY_CHANGES: ReadonlyArray<{ title: string; detail: string }> = [
  {
    title: '공식 발표 및 표준 용어',
    detail: '2025년 7월 22일 NCI CTEP에서 공식 발표되었으며 MedDRA v28.0과 매핑됩니다.',
  },
  {
    title: '혈액·검사 수치 기준 정비',
    detail: '호중구·혈소판·간기능 수치 등 주요 검사 항목의 등급 경계와 표기가 최신 임상 기준으로 정비되었습니다.',
  },
  {
    title: '현대 치료·면역관련 이상사례 반영',
    detail: '면역관문억제제·표적치료·주입관련반응 등 최신 치료에서 나타나는 이상사례 용어와 임상 정의가 보강되었습니다.',
  },
  {
    title: '일상생활(ADL) 및 소아 기준 명시',
    detail: 'Grade 2는 수단적 ADL(장보기·전화·식사준비 등), Grade 3은 자기관리 ADL(목욕·착의·식사·복약 등) 제한으로 구분합니다.',
  },
];

export const CTCAE_V6_COMMON_ADR_EXAMPLES: ReadonlyArray<{
  term: string;
  g1: string;
  g2: string;
  g3: string;
  g4: string;
}> = [
  {
    term: '발열 (Fever)',
    g1: '38.0–39.0°C',
    g2: '>39.0–40.0°C',
    g3: '>40.0°C (24시간 이하)',
    g4: '>40.0°C (>24시간)',
  },
  {
    term: '반구진성 발진 (Rash maculo-papular)',
    g1: '무증상',
    g2: '경미한 증상',
    g3: '체표면적(BSA) >50% 또는 중등도·중증 증상',
    g4: '생명을 위협하는 결과; 긴급 중재 필요',
  },
  {
    term: '호중구수 감소 (Neutrophil count decreased)',
    g1: '<1,500–1,000/mm³',
    g2: '<1,000–500/mm³',
    g3: '<500–100/mm³',
    g4: '<100/mm³',
  },
  {
    term: 'AST / ALT 상승',
    g1: '>ULN–3.0×ULN',
    g2: '>3.0–5.0×ULN',
    g3: '>5.0–20.0×ULN',
    g4: '>20.0×ULN',
  },
  {
    term: '주입관련반응 (Infusion related reaction)',
    g1: '일시적 경증 반응, 주입 중단 불필요',
    g2: '치료·주입 중단 필요, 대증 처치에 신속 반응',
    g3: '지연 반응·증상 재발, 입원 필요',
    g4: '생명 위협, 긴급 중재 필요',
  },
  {
    term: '아나필락시스 (Anaphylaxis)',
    g1: '해당 없음 (—)',
    g2: '해당 없음 (—)',
    g3: '증상성 기관지연축, 비경구 중재 필요, 혈관부종·저혈압',
    g4: '생명 위협, 긴급 중재 필요',
  },
];

export const SAE_STATUTORY_CRITERIA: ReadonlyArray<{ label: string; detail: string }> = [
  {
    label: '① 사망 또는 생명 위협',
    detail: '이상사례로 사망하거나 발생 당시 즉각적인 사망 위험이 있는 상태',
  },
  {
    label: '② 입원 또는 입원기간 연장',
    detail: '이상사례 평가·치료를 위해 입원이 필요하거나 기존 입원이 연장된 경우',
  },
  {
    label: '③ 지속적·중대한 장애 또는 기능저하',
    detail: '일상생활 수행 능력에 지속적·유의한 지장을 초래하는 경우',
  },
  {
    label: '④ 선천적 기형 또는 이상',
    detail: '임신 중 약물 노출과 관련된 선천성 기형·발달 이상',
  },
  {
    label: '⑤ 기타 의학적으로 중요한 상태',
    detail: '즉각 입원·사망이 아니더라도 영구 손상을 막기 위해 의학적·외과적 중재가 필요한 상태(무과립구증, 아나필락시스 등)',
  },
];

/** AI에게 알려 주는 중대성 기준(ICH E2A). 위 표와 같은 다섯 기준이며, 특정 이상반응의 예를 늘리지 않는다. */
export const SERIOUSNESS_CRITERIA_RULE =
  '- 중대성(sae)은 CTCAE 등급과 따로, 입원 여부만이 아니라 ICH E2A 기준으로 판단한다: 사망 또는 발생 당시 생명 위협, 입원·입원기간 연장, 지속적이거나 중대한 장애·기능저하, 선천적 기형, 또는 의학적으로 중요한 사건(당장 생명을 위협하거나 입원에 이르지 않더라도, 의학적 판단으로 환자를 위태롭게 할 수 있거나 위 결과를 막기 위해 처치가 필요할 수 있는 경우). 하나라도 원문 사실로 확인되면 입원 기록이 없어도 그 기준의 중대로 적는다.';

/** AI에게 알려 주는 중증도 기준(NCI CTCAE v6.0). 짧은 리뷰와 긴 원문 Step C가 같은 문구를 쓴다. */
export function buildCtcaeEvaluationRule(prefix = 'causality.'): string {
  return `- 중증도(CTCAE)는 NCI CTCAE v6.0(2025-07-22 발표, MedDRA v28.0 연계) 기준으로 평가한다. Grade 1(경증·관찰만 필요), Grade 2(최소·국소/비침습 중재 필요, 수단적 ADL 제한), Grade 3(중증·의학적으로 중요, 입원/입원연장, 자기관리 ADL 제한), Grade 4(생명 위협·긴급 중재), Grade 5(사망) 기준과 해당 항목의 객관적 근거(체온·검사 수치·BSA·ADL 제한·중재 강도 등)를 대조해 ${prefix}ctcae(예: "CTCAE G2")와 ${prefix}ctcaeReason(항목명과 객관적 판정 근거) 및 pairs[].ctcae에 채운다. 이상반응별 기준을 적용하고 근거 부족 시 해당 반응의 등급을 미평가로 두며 무엇이 부족한지 설명한다.`;
}

/** Extracts numeric CTCAE grade (1-5) from strings like "CTCAE G3 · 중대성(SAE) 검토" or "Grade 2". */
export function extractCtcaeGradeNumber(text?: string): number {
  const clean = (text || '').trim();
  if (!clean) return 0;
  const match = clean.match(/(?:CTCAE\s*)?(?:Grade\s*|G)([1-5])(?:\b|[^\d])/i);
  return match ? Number(match[1]) : 0;
}

export type SaeStatus = 'serious' | 'non-serious' | 'unconfirmed';

/**
 * 이상반응 행의 중대성 입력 상태를 구분한다.
 * - '비중대'가 모든 행에 명시된 경우만 non-serious로 본다(기존 저장 보고서 포함).
 * - 새로 추가한 행은 빈 값으로 시작하므로 unconfirmed가 된다.
 * - 행이 없으면 중대성 근거도 없다고 단정하지 않는다.
 */
export function deriveSaeStatus(
  rows: ReadonlyArray<{ sae?: string }>,
  seriousEvidence = false,
): SaeStatus {
  if (seriousEvidence) return 'serious';
  if (rows.length === 0) return 'unconfirmed';
  const kinds = rows.map(row => saeKind(row.sae));
  if (kinds.includes('serious')) return 'serious';
  if (kinds.every(kind => kind === 'non-serious')) return 'non-serious';
  return 'unconfirmed';
}

/** Formats combined CTCAE grade and SAE status consistently across cards and modals. */
export function formatCtcaeSummary(
  grade: number,
  sae: boolean | SaeStatus,
  seriousLabel = '중대성(SAE) 검토',
): string {
  const status: SaeStatus = typeof sae === 'boolean' ? (sae ? 'serious' : 'non-serious') : sae;
  const gradeLabel = grade >= 1 && grade <= 5 ? `G${grade}` : '미평가';
  const saeLabel = status === 'serious' ? seriousLabel : status === 'non-serious' ? '비중대' : 'SAE 미확인';
  return `CTCAE ${gradeLabel} · ${saeLabel}`;
}
