import { describe, expect, test } from 'vitest';
import { dayMarkersIn } from '../domain/verification/numericDayContext';
import { verifyNumericFormulationGuard } from '../domain/verification/numericGuard';
import { buildNumericGrounding, validateNumericFacts } from '../domain/verification/numericFacts';
import { buildDoseGrounding, validateDoseText } from '../domain/verification/numericDosing';

const held = (source: string, claim: string) =>
  validateDoseText(claim, buildDoseGrounding(source, ['합성약 A']), {}).length > 0;

describe('날짜 표기와 무관하게 회차별 용량·총량을 분리한다', () => {
  test.each([
    ['12/20', '12/21'],
    ['12월 20일', '12월 21일'],
    ['2026년 12월 20일', '2026년 12월 21일'],
    ['2026-12-20', '2026-12-21'],
    ['2026-12-20', '12/21'],
    ['12/20', '2026년 12월 21일'],
  ])('%s·%s: 다른 날의 총량은 보류하고 그날의 총량은 유지한다', (sourceStyle, claimStyle) => {
    const second = sourceStyle.replace(/20(?=일?$)/, '21');
    const claimFirst = claimStyle.replace(/21(?=일?$)/, '20');
    const source = `${sourceStyle} 합성약 A 50mg 1일 2회 투여. ${second} 합성약 A 25mg 1일 1회 투여.`;
    expect(held(source, `${claimStyle} 합성약 A 1일 총용량 100mg이다.`)).toBe(true);
    expect(held(source, `${claimStyle} 합성약 A 50mg 투여.`)).toBe(true);
    expect(held(source, `${claimStyle} 합성약 A 1일 총용량 25mg이다.`)).toBe(false);
    expect(held(source, `${claimFirst} 합성약 A 1일 총용량 100mg이다.`)).toBe(false);
  });

  test('기간은 양 끝 날짜에 같은 근거를 준다', () => {
    const source = '12/20~12/25 합성약 A 50mg 1일 2회 투여.';
    expect(held(source, '12/20 합성약 A 1일 총용량 100mg이다.')).toBe(false);
    expect(held(source, '12/25 합성약 A 1일 총용량 100mg이다.')).toBe(false);
    expect(held(source, '12/20~12/25 합성약 A 1일 총용량 100mg이다.')).toBe(false);
  });

  test('날짜 없는 처방은 그날 다른 용량 기록이 없을 때만 근거가 된다', () => {
    expect(held('12월 21일 입원.\n합성약 A 50mg 1일 2회 투여.', '12월 21일 합성약 A 50mg 투여.')).toBe(false);
    expect(held('12월 21일 입원.\n합성약 A 50mg 1일 2회 투여.', '12월 21일 합성약 A 1일 총용량 100mg이다.')).toBe(false);
    const changed = '합성약 A 50mg 1일 2회 투여.\n12월 21일 합성약 A 25mg 투여.';
    expect(held(changed, '12월 21일 합성약 A 1일 총용량 100mg이다.')).toBe(true);
    expect(held(changed, '12월 21일 합성약 A 50mg 투여.')).toBe(true);
  });

  test('연도가 둘 이상인 같은 월일은 임의로 고르지 않는다', () => {
    const source = '2025-12-21 합성약 A 50mg 1일 2회 투여. 2026-12-21 합성약 A 25mg 1일 1회 투여.';
    expect(held(source, '12/21 합성약 A 1일 총용량 100mg이다.')).toBe(true);
  });

  test('분수 정제·복합 함량·혈압을 날짜로 보지 않는다', () => {
    for (const text of ['합성약 A 1/2정', '합성약 A 1/2 T', '합성약 10/20mg', 'BP 12/8', '혈압 120/80', '13/40', '1/2 tab']) {
      expect(dayMarkersIn(text), text).toEqual([]);
    }
    expect(dayMarkersIn('12/21 투여').map((marker) => marker.key)).toEqual(['date:12-21']);
  });
});

describe('약을 특정할 수 없으면 원문 전체와 대조하고, 특정되면 그 약의 기록과 대조한다', () => {
  const heldWith = (source: string, claim: string, known: string[] = [], rowDrug?: string) =>
    validateDoseText(claim, buildDoseGrounding(source, known), rowDrug ? { rowDrug } : {}).length > 0;
  const two = '합성약 A 50mg 투여. 합성약 B 25mg 투여.';

  test('역할 표현이나 앞뒤 수식어가 붙어도 같은 약으로 본다', () => {
    const source = '합성약 A 10mg 복용.';
    for (const claim of ['의심약 합성약 A 10mg 복용.', '의심약 10mg 복용.', '병용 중인 합성약 A 10mg 복용.', '초회 투여 10mg 후 발진.', '합성약 A정 10mg 복용.']) {
      expect(heldWith(source, claim), claim).toBe(false);
      expect(heldWith(source, claim.replace('10mg', '20mg')), claim).toBe(true);
    }
    expect(heldWith('의심약 합성약 A 25mg 투여. 합성약 A 50mg 투여.', '합성약 A 25mg 투여.')).toBe(false);
  });

  test('이름이 확인된 다른 약의 용량은 계속 보류한다', () => {
    for (const known of [[], ['합성약 A', '합성약 B']]) {
      expect(heldWith(two, '합성약 B 50mg 투여.', known)).toBe(true);
      expect(heldWith(two, '의심약 합성약 B 50mg 투여.', known)).toBe(true);
      expect(heldWith(two, '합성약 B정 50mg 투여.', known)).toBe(true);
    }
    expect(heldWith(two, '50mg', [], '합성약b(성분명)')).toBe(true);
    expect(heldWith('메틸합성론 40mg 투여. 합성론 10mg 투여.', '합성론 40mg 투여.')).toBe(true);
  });

  test('기간은 양 끝 날짜의 기록과 모두 맞아야 한다', () => {
    const changed = '12/20 합성약 A 50mg 투여. 12/21 합성약 A 25mg 투여.';
    expect(heldWith(changed, '12/20~12/21 합성약 A 25mg 투여.')).toBe(true);
    expect(heldWith(changed, '12/20~12/21 합성약 A 50mg 투여.')).toBe(true);
    expect(heldWith('12/20 합성약 A 25mg 투여. 12/21 합성약 A 25mg 투여.', '12/20~12/21 합성약 A 25mg 투여.')).toBe(false);
  });

  test('1회량만으로 1일 총량을 인정하지 않고 하루 양으로 적힌 값은 인정한다', () => {
    for (const source of ['합성약 A 50mg 필요 시 복용.', '합성약 A 50mg 투여.', '12/20 합성약 A 50mg 필요 시 복용.']) {
      for (const claim of ['합성약 A 1일 총용량 50mg', '1일 총용량 50mg', '12/20 합성약 A 1일 총용량 50mg']) {
        expect(heldWith(source, claim), `${source} / ${claim}`).toBe(true);
      }
    }
    for (const source of ['합성약 A 하루 50mg 복용.', '합성약 A 50mg/day 투여.', '합성약 A 50mg 1일 1회 투여.', '합성약 A 25mg BID 투여.']) {
      expect(heldWith(source, '합성약 A 1일 총용량 50mg'), source).toBe(false);
    }
  });
});

test('원문에 없던 검사 단위는 값을 유지한 채 확인 안내를 남기고, 다른 단위나 값은 보류한다', () => {
  const check = (rawText: string, opinion: string) => verifyNumericFormulationGuard({ rawText, opinion });
  const added = check('ANC 420 확인.', 'ANC 420/µL이었다.');
  expect(added.ok).toBe(true);
  expect(added.warnings.join()).toContain('확인하세요');
  expect(check('ANC 420/µL 확인.', 'ANC 420이었다.')).toMatchObject({ ok: true, warnings: [] });
  expect(check('크레아티닌 1.2 mg/dL 확인.', '크레아티닌 1.2 µmol/L이었다.').ok).toBe(false);
  expect(check('ANC 420 확인.', 'ANC 240/µL이었다.').ok).toBe(false);
  const facts = buildNumericGrounding('ANC 420 확인.');
  expect(validateNumericFacts('ANC 420/µL', facts)).toEqual([]);
  expect(validateNumericFacts('ANC 240/µL', facts)).not.toEqual([]);
});

describe('투약 빈도는 같은 투약 지시에만 연결한다', () => {
  test.each([
    '합성약 A 50mg PO BID 투여.',
    '합성약 A 50mg [P.O] 1일 2회 투여.',
    '합성약 A 50mg 경구 1일 2회 투여.',
    '합성약 A 50mg 1정씩 1일 2회 투여.',
    '합성약 A 50mg, 1일 2회 투여.',
    '합성약 A 50mg (1일 2회) 투여.',
    '합성약 A 50mg 12시간마다 투여.',
    '합성약 A 50mg 1일 2회 복용 후 구토 발생.',
    '합성약 A 50mg 1일 2회 후 구토 발생.',
  ])('정상 총량을 유지한다: %s', (source) => {
    expect(held(source, '합성약 A 1일 총용량 100mg이다.')).toBe(false);
  });

  test.each([
    '합성약 A 50mg 1일 2회 구토 발생.',
    '합성약 A 50mg, 1일 2회 구토를 호소함.',
    '합성약 A 50mg 2정씩 1일 2회 투여.',
    '합성약 A 50mg 투여 후 구토 1일 2회.',
  ])('증상 횟수나 다른 1회량으로 만든 총량은 보류한다: %s', (source) => {
    expect(held(source, '합성약 A 1일 총용량 100mg이다.')).toBe(true);
  });
});
