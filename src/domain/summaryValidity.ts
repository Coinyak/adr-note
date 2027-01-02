/** 문항 없이 온 AI 총점 요약의 성립 여부. 글은 고치지 않고 계산과 대표 쌍 선택에서만 뺀다. */
import { isImpossibleSummary } from './scaleTotal';

export { isImpossibleSummary };

/** 문항 없는 AI 요약이 있을 수 없는 값이면 쌍 안내에 올릴 문구를 돌려준다. */
export function summaryConflict(kor: string, naranjo: string): string {
  const names = [isImpossibleSummary(kor, 'kor') ? '한국형' : '', isImpossibleSummary(naranjo, 'naranjo') ? 'Naranjo' : ''].filter(Boolean);
  return names.length > 0 ? `${names.join('·')} 총점 표기가 점수 범위·등급과 맞지 않음 — 확인 필요` : '';
}
