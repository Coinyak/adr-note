/** 문항 없이 온 AI 총점 요약의 성립 여부. 글은 고치지 않고 계산과 대표 쌍 선택에서만 뺀다. 등급 이름은 고정 목록만 읽는다. */
import { computeKorGrade, computeNaranjoGrade } from './causalityRules';
import { KOR_ALLOWED_SCORES, NARANJO_ALLOWED_SCORES } from './scaleTotal';

const GRADE_NAMES: Record<string, string> = {
  certain: 'top', definite: 'top', probable: 'Probable', possible: 'Possible', unlikely: 'Unlikely', doubtful: 'Doubtful',
  '확실': 'top', '확실함': 'top', '상당히 확실': 'Probable', '상당히 확실함': 'Probable', '가능': 'Possible', '가능함': 'Possible',
  '가능성 적음': 'bottom', '가능성 낮음': 'bottom', '의심': 'bottom', '의심스러움': 'bottom',
};

/** 문항 없이 온 'N점 (등급)' 요약이 척도에 있을 수 없는 값인지. 글은 고치지 않는다. 읽을 수 없는 형식은 판단하지 않는다. */
export function isImpossibleSummary(summary: string, kind: 'kor' | 'naranjo'): boolean {
  const match = /^\s*(-?\d+)\s*점(?:\s*\((.*)\))?\s*$/.exec(summary);
  if (!match) return false;
  const total = Number(match[1]);
  const allowed = Object.values(kind === 'kor' ? KOR_ALLOWED_SCORES : NARANJO_ALLOWED_SCORES);
  const min = allowed.reduce((sum, scores) => sum + Math.min(...scores), 0);
  const max = allowed.reduce((sum, scores) => sum + Math.max(...scores), 0);
  if (total < min || total > max) return true;
  const name = GRADE_NAMES[match[2]?.trim().toLowerCase() ?? ''];
  if (!name) return false;
  const expected = kind === 'kor' ? computeKorGrade(total) : computeNaranjoGrade(total);
  const [top, bottom] = kind === 'kor' ? ['Certain', 'Unlikely'] : ['Definite', 'Doubtful'];
  return (name === 'top' ? top : name === 'bottom' ? bottom : name) !== expected;
}

/** 문항 없는 AI 요약이 있을 수 없는 값이면 쌍 안내에 올릴 문구를 돌려준다. */
export function summaryConflict(kor: string, naranjo: string): string {
  const names = [isImpossibleSummary(kor, 'kor') ? '한국형' : '', isImpossibleSummary(naranjo, 'naranjo') ? 'Naranjo' : ''].filter(Boolean);
  return names.length > 0 ? `${names.join('·')} 총점 표기가 점수 범위·등급과 맞지 않음 — 확인 필요` : '';
}
