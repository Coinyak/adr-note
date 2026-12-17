import type { AdrCase, WorkflowStep } from '../types/adr';

/** 작성 단계는 rawEmr만, 첨삭·리뷰 단계는 rawEmr이 없을 때 보존된 originalDetail을 원문 소스로 쓴다. */
export function resolveOriginText(
  curCase: Pick<AdrCase, 'rawEmr' | 'originalDetail'>,
  step: WorkflowStep,
): string {
  const raw = curCase.rawEmr ?? '';
  if (raw.trim()) return raw;
  if (step < 2) return '';
  const preserved = curCase.originalDetail ?? '';
  return preserved.trim() ? preserved : '';
}
