import type { AdrCase, ReportConfig } from '../types/adr';
import { SAMPLE_CASES } from '../data/seedCases';
import { rebuildCaseTexts } from '../utils/ruleEngine';

/** 예시 사례를 중복 없이 앞에 추가하고 편집 중이면 열 문서 ID를 돌려준다. */
export function loadSampleCasesIntoCases(params: {
  cases: AdrCase[];
  reportConfig: ReportConfig;
}): { nextCases: AdrCase[]; openedId?: string } {
  const existing = new Set(params.cases.map((item) => item.id));
  const samples = SAMPLE_CASES
    .filter((sample) => !existing.has(sample.id))
    .map((sample) => rebuildCaseTexts(sample, params.reportConfig, true));
  const nextCases = [
    ...samples,
    ...params.cases.filter((item) => !(item.isBlank && !item.detail.trim() && !item.title.trim() && !item.writingNotes?.length)),
  ];
  const openedId = (samples[0] || SAMPLE_CASES.find((sample) => existing.has(sample.id)))?.id;
  return { nextCases: nextCases.length ? nextCases : params.cases, openedId };
}
