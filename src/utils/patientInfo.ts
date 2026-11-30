import type { AdrCase, MetaField, PatientInfoSet } from '../types/adr';

export const DEFAULT_PATIENT_INFO_SETS: PatientInfoSet[] = [
  { id: 'basic', name: '기본 정보', fields: ['성명', '성별/연령', '진료과', '주진단'] },
  { id: 'reporting', name: '이상반응 보고', fields: ['등록번호', '병동', '보고일', '보고자', '증상발현일'] },
];

const summaryFields: Partial<Record<string, 'patientName' | 'regNo' | 'sexAge' | 'dept' | 'dx'>> = {
  성명: 'patientName',
  등록번호: 'regNo',
  '성별/연령': 'sexAge',
  진료과: 'dept',
  주진단: 'dx',
};

export function applyPatientInfoSet(current: AdrCase, fields: string[]): AdrCase {
  const names = new Set(fields);
  const selected = [...names].flatMap<MetaField>((k) => {
    const existing = current.meta.filter((field) => field.k === k);
    return existing.length > 0
      ? existing.map((field) => ({ ...field, manual: true }))
      : [{ k, v: '', manual: true }];
  });
  const filled = current.meta.filter((field) => !names.has(field.k) && field.v.trim());
  return { ...current, showMeta: true, writeShowMeta: true, meta: [...selected, ...filled] };
}

export function updatePatientInfoValue(current: AdrCase, index: number, value: string): AdrCase {
  const field = current.meta[index];
  if (!field || field.v === value) return current;
  const summaryKey = Object.prototype.hasOwnProperty.call(summaryFields, field.k) ? summaryFields[field.k] : undefined;
  return {
    ...current,
    ...(summaryKey ? { [summaryKey]: value.trim() } : {}),
    meta: current.meta.map((item, i) => (i === index ? { ...item, v: value } : item)),
  };
}
