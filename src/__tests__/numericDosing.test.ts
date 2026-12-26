import { describe, expect, test } from 'vitest';
import { isWrittenDate } from '../domain/verification/numericDates';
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

test('기준값과 제형을 언급한 것을 지어낸 값으로 보지 않는다', () => {
  const severities = (rawText: string, opinion: string) => verifyNumericFormulationGuard({ rawText, opinion, suspectRows: [{ drug: '합성약 A' }] }).violations.map((item) => item.severity);
  const plan = 'CK 180 U/L. Will stop 합성약 A if CK > 1000.';
  expect(severities(plan, 'CK 1000 U/L을 초과하면 중단하기로 하였다.')).toEqual([]);
  expect(severities(plan, 'CK 1800 U/L이 확인되었다.')).toEqual(['error']);
  expect(severities('합성약 A 20mg 복용.', '제형(서방정·캡슐 등)이 적혀 있지 않아 확인이 필요하다.')).toEqual([]);
  for (const opinion of ['합성약 A 서방정을 복용하였다.', '서방정 20mg을 복용하였다.']) expect(severities('합성약 A 20mg 복용.', opinion), opinion).toEqual(['error']);
});

test('이름 없이 적힌 체온도 근거로 인정하고, 다른 수를 체온으로 인정하지 않는다', () => {
  const held = (rawText: string, opinion: string) => verifyNumericFormulationGuard({ rawText, opinion }).violations.some((item) => item.severity === 'error');
  const source = '4/20 얼굴과 몸통에 홍반성 발진, 38.6도.';
  for (const opinion of ['BT 38.6℃로 상승하였다.', 'BT 38.6', '체온 38.6도', '발열 38.6도']) expect(held(source, opinion), opinion).toBe(false);
  expect(held(source, 'BT 39.6℃로 상승하였다.')).toBe(true);
  expect(verifyNumericFormulationGuard({ rawText: '합성약 A 38.6mg 투여 후 발진.', opinion: 'BT 38.6℃로 상승하였다.' }).violations).toEqual([
    expect.objectContaining({ code: 'V3', severity: 'warning', details: expect.objectContaining({ reason: 'missing_evidence' }) }),
  ]);
});

test('날짜 뒤에 오는 낱말이나 표기 때문에 원문의 날짜를 놓치지 않는다', () => {
  for (const [source, date] of [
    ['4/21 알로푸리놀 종료', '2026-04-21'], ['4/21 정형외과 협진', '2026-04-21'], ['4/21 회진 시 중단', '2026-04-21'], ['ALT 98.\n4/21 종료', '2026-04-21'],
    ['11/02/2026 started', '2026-11-02'], ['Jun 15, 2026 started', '2026-06-15'], ['26.06.15 시작', '2026-06-15'], ['20260615 시작', '2026-06-15'], ['2026년 6월 15일 시작', '2026-06-15'],
  ]) expect(isWrittenDate(date, source), source).toBe(true);
  for (const source of ['2025-06-15 시작', '2026-06-25 시작', '혈압 120/80']) expect(isWrittenDate('2026-06-15', source), source).toBe(false);
  expect(isWrittenDate('2026-01-05', '2025-12-20 시작. 1/5 발진')).toBe(true);
  expect(isWrittenDate('2025-08-10', '2026-08-20 상담. 8/10부터 복용')).toBe(false);
  expect(isWrittenDate('2026-06-15', '1980년생. 26.06.15 시작')).toBe(true);
  for (const [word, date] of [['이틀 뒤', '2026-06-17'], ['사흘째', '2026-06-17'], ['일주일 뒤', '2026-06-22'], ['보름 후', '2026-06-30']]) {
    const source = `2026-06-15 증량. ${word} 어지러움 발생.`;
    expect(verifyNumericFormulationGuard({ rawText: source, opinion: `${date} 어지러움이 발생하였다.` }).violations, source).toEqual([]);
  }
});

test('격자형 검사표의 약물 농도 단위 열과 같은 줄의 단독 수치는 근거로 인정하고 범위·미기재 값은 차단한다', () => {
  const rawText = '검사항목\t단위\t참고치\t결과\n합성약 A\tug/mL\t10~20\t11.8';
  const okOpinion = verifyNumericFormulationGuard({
    rawText,
    opinion: '합성약 A 혈중 농도 11.8 ug/mL가 확인되었다.',
    detail: '합성약 A 농도 11.8 ug/mL 측정됨.',
    knownDrugs: ['합성약 A'],
  });
  expect(okOpinion.violations.filter((item) => item.details?.reason === 'dosage')).toEqual([]);

  for (const bad of ['99.9 ug/mL', '10 ug/mL', '20 ug/mL']) {
    const result = verifyNumericFormulationGuard({
      rawText,
      opinion: `합성약 A 농도 ${bad}가 확인되었다.`,
      knownDrugs: ['합성약 A'],
    });
    expect(result.violations.filter((item) => item.details?.reason === 'dosage').map((item) => item.severity), bad).toEqual(['error']);
  }

  // 숫자만 적힌 날짜(YYYYMMDD)와 단일 숫자 참고치 열은 근거에서 제외하고, 행 약물 소유자를 유지한다(CRLF 포함).
  const dateRow = '검사일\t검사항목\t단위\t참고치\t결과\n20260615\t합성약 A\tug/mL\t20\t11.8';
  for (const bad of ['20260615 ug/mL', '20 ug/mL']) {
    const res = verifyNumericFormulationGuard({ rawText: dateRow, opinion: `합성약 A 농도 ${bad}`, knownDrugs: ['합성약 A'] });
    expect(res.violations.filter((item) => item.details?.reason === 'dosage').map((item) => item.severity), bad).toEqual(['error']);
  }
  const crlfTable = '항목\t결과\t단위\r\n합성약 A\t11.8\tug/mL\r\n합성약 B2\t2\tug/mL';
  const crossDrug = verifyNumericFormulationGuard({ rawText: crlfTable, opinion: '합성약 A 2 ug/mL가 확인되었다.', knownDrugs: ['합성약 A', '합성약 B2'] });
  expect(crossDrug.violations.filter((item) => item.details?.reason === 'dosage').map((item) => item.severity)).toEqual(['error']);
});

test('이상반응 처치(action) 용량·제형은 증상 스팬이 아닌 다른 스팬의 기록과도 대조하고 없는 값은 차단한다', () => {
  const spans = [
    { spanId: 'S0001', rawExcerpt: '2026-12-03 14:10 전신 두드러기와 호흡곤란 발생함.' },
    { spanId: 'S0002', rawExcerpt: '2026-12-03 14:15 응급처치로 에피네프린 0.3mg IM, 로프민 2mg cap 투여함.' },
  ];
  const rawText = spans.map((s) => s.rawExcerpt).join('\n');
  const checkAction = (action: string) => verifyNumericFormulationGuard({
    rawText,
    spans,
    adrRows: [{
      term: '아나필락시스',
      action,
      evidenceSpans: [{ spanId: 'S0001', quote: '전신 두드러기와 호흡곤란 발생함.' }],
    }] as unknown as Parameters<typeof verifyNumericFormulationGuard>[0]['adrRows'],
    knownDrugs: ['에피네프린', '로프민'],
  });
  expect(checkAction('에피네프린 0.3mg IM, 로프민 2mg cap 투여').violations.filter((item) => item.severity === 'error')).toEqual([]);
  expect(checkAction('에피네프린 99mg IM 투여').violations.filter((item) => item.details?.reason === 'dosage').map((item) => item.severity)).toEqual(['error']);
  expect(checkAction('로프민 서방정 2mg 투여').violations.filter((item) => item.details?.reason === 'formulation').map((item) => item.severity)).toEqual(['error']);

  // 다른 확정 행의 action 값은 근거로 섞지 않는다.
  const crossConfirmed = verifyNumericFormulationGuard({
    rawText,
    spans,
    confirmed: { adrRows: [{ term: '발진', action: '합성약 A 서방정 99mg 투여' }] },
    adrRows: [{
      term: '호흡곤란',
      action: '합성약 A 서방정 99mg 투여',
      evidenceSpans: [{ spanId: 'S0001', quote: '전신 두드러기와 호흡곤란 발생함.' }],
    }] as unknown as Parameters<typeof verifyNumericFormulationGuard>[0]['adrRows'],
    knownDrugs: ['합성약 A'],
  });
  expect(crossConfirmed.violations.filter((item) => item.details?.reason === 'dosage').map((item) => item.severity)).toEqual(['error']);
  expect(crossConfirmed.violations.filter((item) => item.details?.reason === 'formulation').map((item) => item.severity)).toEqual(['error']);
});
