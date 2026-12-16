import type { WhoCheckItem } from '../types/adr';

/**
 * 시드 예시 문서(`c1`) 전용 사전 작성 체크 메모.
 * 코어 평가 엔진(`evalChecklist`)에는 사례별 분기를 두지 않고 시드 데이터 영역에서만 제공한다.
 */
export function getSeedWhoChecks(
  caseId: string,
  overrideWhoKey?: string | null,
): Record<string, WhoCheckItem[]> | null {
  if (caseId !== 'c1' || (overrideWhoKey && overrideWhoKey !== 'Probable')) return null;
  return {
    Certain: [
      { state: 'ok', note: '16:20 주입 시작 → 18:25 발열·오한 발현으로 시간적 선후성 성립' },
      { state: 'no', note: '동일 시간대 Velcade 저혈압 가능성(8~12%) 및 기저 고혈압약 병용 존재' },
      { state: 'ok', note: '주입 종료·수액 부하 및 대증처치 후 호전 (다만 00:15 지연 저혈압 동반)' },
      { state: 'no', note: '2~4차(5/28·6/4·6/11) 전처치 유지 하 무증상으로 재투여 양성 아님' },
    ],
    Probable: [
      { state: 'ok', note: 'Daratumumab 1차 정맥 주입 중 2시간 5분 뒤 급성 발열·오한 발현' },
      { state: 'ok', note: '1차 특이 IRR(37%) 양상과 부합해 병용약·기저질환 단독 가능성은 낮음' },
      { state: 'ok', note: '투여 종료 및 수액·트라마돌 처치 후 회복' },
      { state: 'ok', note: '동일 조건 무전처치 재투여 양성 정보 없음 (2~4차 표준 전처치 완료)' },
    ],
    Possible: [
      { state: 'ok', note: '시간적·약물학적 인과관계 타당' },
      { state: 'no', note: '주 의심약물은 다잘렉스주이나 엄격 기준 시 Velcade 설명 여지 잔존' },
      { state: 'no', note: '투여 중단 후 경과 및 회복 정보는 충분히 확인됨' },
    ],
    Unlikely: [
      { state: 'no', note: '약물과의 인과관계가 낮다고 보기 어려움 (1차 IRR 라벨 빈도 37%)' },
      { state: 'no', note: '질병·타 약물만으로 완전 설명되지 않음' },
    ],
    Conditional: [
      { state: 'no', note: '비정상적 단독 실험치 사례가 아님' },
      { state: 'no', note: '핵심 투약·발현·회복 시점 확보됨' },
    ],
    Unassessable: [
      { state: 'no', note: '필수 경과 정보가 확보되어 평가 가능' },
    ],
  };
}
