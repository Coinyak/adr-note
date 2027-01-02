/** 환자 값은 문자열로 유지한다. 숫자 응답은 측정치 두 항목에서만 허용한다. */
export function readPatientFields(input: unknown): Record<string, string> | undefined {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return;
  const fields: Record<string, string> = {};
  for (const [key, value] of Object.entries(input)) {
    if (typeof value === 'string') fields[key] = value;
    else if ((key === 'height' || key === 'weight') && typeof value === 'number' &&
      value > 0 && value <= Number.MAX_SAFE_INTEGER) {
      fields[key] = String(value);
    }
  }
  return Object.keys(fields).length ? fields : undefined;
}

const PATIENT = { name: '', regNo: '', sexAge: '', dept: '', ward: '', dx: '', height: '', weight: '' };
const patientRule = (reportItems: string) => `원문에서 확인되는 환자명·등록번호·체중(weight)·키(height)·병동(ward)${reportItems} patient에 문자열로 적고 모르면 비운다. 병동(ward)과 진료과(dept)를 구분한다. patient.dx는 입원 주진단(기저질환)만 넣고 이번 약물 이상반응(예: 약물 유발 CDI)은 제외한다.`;

/** 단문 리뷰와 장문 표 추출이 같은 환자 항목을 요청한다. 보고일·보고자는 진료 기록의 작성일·작성자와 섞이기 쉬워 장문에서는 요청하지 않는다. */
export const REVIEW_PATIENT_FIELD = `"patient":${JSON.stringify({ ...PATIENT, reporter: '' })}`;
export const REVIEW_PATIENT_RULE = patientRule('·보고일(reportDate)·보고자(reporter)를');
export const EXTRACT_PATIENT_FIELD = `"patient":${JSON.stringify(PATIENT)}`;
export const EXTRACT_PATIENT_RULE = patientRule('을');
