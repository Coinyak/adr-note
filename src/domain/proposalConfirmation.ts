import type { StructuredProposal } from '../types/adr';

/**
 * 수락(적용) 클릭 없이는 절대 반영되지 않는 제안 종류.
 * 본문 정리는 작성 본문을 바꾸고, 보고서 분리는 문서를 새로 만들며,
 * 증상 묶기는 이상반응 표를 바꾸므로 "모두 적용" 같은 일괄 반영 경로도 타지 않게 한다.
 * 사실 근거 보류로 표시된 후보(confirmOnly)도 개별 확인 대상이다.
 */
export function isConfirmOnlyProposal(
  kindOrProposal: StructuredProposal['kind'] | Pick<StructuredProposal, 'kind' | 'confirmOnly'>,
): boolean {
  if (typeof kindOrProposal !== 'string') {
    if (kindOrProposal.confirmOnly) return true;
    return isConfirmOnlyProposal(kindOrProposal.kind);
  }
  return kindOrProposal === 'detail' || kindOrProposal === 'split' || kindOrProposal === 'symptomGroup';
}
