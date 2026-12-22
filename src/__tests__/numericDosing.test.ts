import { describe, expect, test } from 'vitest';
import { dateMarkersIn } from '../domain/verification/numericDates';
import { verifyNumericFormulationGuard } from '../domain/verification/numericGuard';

const check = (rawText: string, opinion: string, knownDrugs: string[] = []) =>
  verifyNumericFormulationGuard({ rawText, opinion, knownDrugs }).violations
    .filter((item) => item.details?.reason === 'dosage')
    .map((item) => `${item.severity}:${item.details?.value}`);

/** 앱에서 쓰는 모델이 합성 사례에 실제로 답한 표현이다. 모두 맞는 내용인데 보류되던 것이다. */
describe('원문의 용량을 올바르게 쓴 의견은 보류하지 않는다', () => {
  test.each([
    ['2026-12-03 14:00 신우신염으로 세프트리악손 2g을 생리식염수 100mL에 섞어 정맥 점적 시작함.', '세프트리악손 2g을 생리식염수 100mL에 혼합하여 2026-12-03 14:00부터 투여하였다.', ['세프트리악손', '생리식염수']],
    ['암로디핀/발사르탄 5/80mg 1일 1회 복용 중. 2026-11-10 10/160mg으로 변경함. 2026-12-01 5/160mg으로 다시 변경함.', '2026-11-10 10/160mg으로 증량되었고, 2026-12-01 발사르탄은 160mg 그대로 두고 암로디핀만 5mg으로 감량하였다.', ['암로디핀/발사르탄']],
    ['2026-11-20 PSL 5mg 8T qd (40mg/day) 시작. 11/27 30mg/day로 감량.', '2026-11-20 40mg/day(5mg 8정 qd)로 시작되었고 11/27 30mg/day로 감량되었다.', []],
    ['불면증으로 졸피뎀 10mg을 자기 전 필요시 1정씩 복용함. 2026-12-11 트라조돈 25mg으로 변경함.', '졸피뎀 10mg을 불면증에 필요시 복용하던 환자이다.', ['졸피뎀']],
    ['아세트아미노펜 650mg 복용함.', '성인 1일 상한(4000mg)을 고려하였다.', []],
    ['세프트리악손 2g 투여. 아목시실린/클라불란산 500/125mg 복용.', '세프트리악손 2,000mg과 아목시실린/클라불란산 625mg을 투여하였다.', []],
    ['ALT 655 확인. CRP 12 확인.', 'ALT 655 IU/L, CRP 12 mg/L로 상승하였다.', []],
    ['합성약 A 10mg 복용.', '의심약 합성약 A정 10mg 복용 후 발생하였다.', ['합성약 A']],
  ])('%s', (rawText, opinion, drugs) => {
    expect(check(rawText, opinion, drugs)).toEqual([]);
  });

  test.each([
    ['아세트아미노펜 650mg을 2정씩 하루 3번 복용함.', '1일 3900mg을 복용하였다.', '650mg × 6'],
    ['옥살리플라틴 140mg 2주 간격으로 4차까지 투여함.', '누적 560mg이 투여되었다.', '140mg × 4'],
    ['졸피뎀 10mg 1정 복용하고 1시간 뒤 1정을 더 복용함.', '총 20mg을 복용하였다.', '10mg × 2'],
  ])('원문 용량을 곱한 값은 지우지 않고 계산식을 안내한다: %s', (rawText, opinion, calculation) => {
    const { violations } = verifyNumericFormulationGuard({ rawText, opinion });
    expect(violations.map((item) => item.severity)).toEqual(['warning']);
    expect(violations[0].message).toContain(calculation);
  });
});

describe('원문에서 나올 수 없는 용량은 보류한다', () => {
  test.each([
    ['없는 값', '합성약 A 170mg을 복용하였다.', '170mg'],
    ['10배', '합성약 A 500mg을 복용하였다.', '500mg'],
    ['단위', '합성약 A 50g을 복용하였다.', '50g'],
    ['다른 약의 용량', '합성약 A 80mg을 복용하였다.', '80mg'],
    ['없는 인슐린 단위', '합성약 C 25단위를 투여하였다.', '25iu'],
  ])('%s', (_label, opinion, value) => {
    const source = '합성약 A 50mg 1일 2회 복용. 합성약 B 80mg 1일 1회 복용. 합성약 C 18단위 투여.';
    expect(check(source, opinion, ['합성약 A', '합성약 B', '합성약 C'])).toEqual([`error:${value}`]);
  });

  test('약 이름이 용량 바로 옆에 없으면 다른 약의 용량으로 단정하지 않는다', () => {
    const source = '합성약 A 50mg 복용. 합성약 A 중단하고 합성약 D 2mg 투여.';
    expect(check(source, '합성약 B를 중단하고 합성약 D 2mg을 투여하였다.', ['합성약 A', '합성약 B'])).toEqual([]);
    expect(check('합성약 AB 50mg 복용. 합성약 A 20mg 복용.', '합성약 A 50mg 복용.', ['합성약 A', '합성약 AB'])).toEqual(['error:50mg']);
  });
});

test('분수 정제·복합 함량·혈압을 날짜로 보지 않는다', () => {
  for (const text of ['합성약 A 1/2정', '합성약 A 1/2 T', '합성약 10/20mg', 'BP 12/8', '혈압 120/80', '13/40', '1/2 tab']) {
    expect(dateMarkersIn(text), text).toEqual([]);
  }
  expect(dateMarkersIn('12/21 투여, 2026년 1월 3일 중단').map((marker) => marker.date)).toEqual(['12-21', '2026-01-03']);
});
