/** 앱이 쓰는 식약처 공공데이터 서비스. 포털에서 하나씩 활용신청해야 하고 인증키는 함께 쓴다. id는 `check_mfds_apis_cmd`의 결과와 맞춘다. */
export interface MfdsService {
  id: string;
  label: string;
  /** 신청하면 앱에서 볼 수 있는 것. */
  gives: string;
  applyUrl: string;
}

const applyPage = (dataset: number) => `https://www.data.go.kr/data/${dataset}/openapi.do`;

export const MFDS_SERVICES: readonly MfdsService[] = [
  { id: 'perm_v08', label: '의약품 제품 허가정보', gives: '허가사항의 이상반응 원문 (전문의약품 포함)', applyUrl: applyPage(15095677) },
  { id: 'easy_drug', label: '의약품개요정보 (e약은요)', gives: '일반의약품의 이상반응 안내', applyUrl: applyPage(15075057) },
  { id: 'dur', label: 'DUR 품목정보', gives: '제품별 병용금기 · 노인주의', applyUrl: applyPage(15059486) },
  { id: 'dur_ingredient', label: 'DUR 성분정보', gives: '1일 최대용량 · 최대 투여기간 · 성분별 병용금기', applyUrl: applyPage(15056780) },
];

/** 활용신청 화면의 `활용목적에 대한 설명` 칸에 붙여 넣을 글. */
export const MFDS_APPLY_PURPOSE = '병원 약물이상반응(ADR) 평가 보조 데스크톱 앱에서 의약품 허가사항과 DUR 공식 근거 확인용';
