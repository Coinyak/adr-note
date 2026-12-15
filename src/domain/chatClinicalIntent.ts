/**
 * 임상 질문·분석 의도가 섞인 발화인지 본다. `"발현일이 투여 종료 후인데 인과성 확인해줘"`처럼
 * 로컬 조회 단어와 임상 판단 요청이 함께 있으면 정적 단답 대신 LLM 문맥으로 보낸다.
 */
const CLINICAL_ANALYSIS_INTENT_RE =
  /(?:인과성|상관성|인과\s*관계|평가|판단|분석|해석|가능성|위험|원인|기전|감별|중대성|중증도|CTCAE|SAE|Naranjo|나란조|한국형|WHO[-\s]?UMC|상호작용|금기|허가사항|문헌|근거|치료|처치|예후|재투여\s*(?:가능|위험|권고|금기|평가|판단))/i;

export function hasClinicalAnalysisIntent(text: string): boolean {
  const normalized = (text || '').replace(/\s+/g, ' ').trim();
  return Boolean(normalized) && CLINICAL_ANALYSIS_INTENT_RE.test(normalized);
}
