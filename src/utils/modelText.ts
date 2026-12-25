/** 모델 출력과 비교 키의 유니코드 특수 공백·비정규 하이픈을 일반 ASCII 공백·하이픈으로 맞춘다(원문 인용·치환 원문에는 쓰지 않는다). */
export function normalizeModelText(text: string): string {
  return text
    .replace(/[\u00a0\u1680\u2000-\u200a\u202f\u205f\u3000]/g, ' ')
    .replace(/[\u2010\u2011\u2012\u2013\u2212]/g, '-');
}
