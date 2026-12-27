// 새 표기에서 맞는 의견이 막히면 표기 패턴을 늘리지 말고 이 성질을 지키는지 본다.
import { describe, expect, test } from 'vitest';
import { verifyNumericFormulationGuard } from '../domain/verification/numericGuard';

const mulberry32 = (seed: number) => {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
};

const SYMBOLS = ['▶', '⟶', '⇒', '→', '▸', '◇', '◆', '•', '※', '≈', '⋯', '‖', '§', '†', '‡', '»', '›', '◀', '◁', '●', '○'];
const LAB_NAMES = ['Hb', 'Cr', 'AST', 'ALT', 'WBC', 'PLT', 'BUN', 'CK', 'CRP', 'ALP'];
const LAB_UNITS = ['', ' g/dL', ' mg/dL', ' U/L', ' mg/L', ' /µL'] as const;
const DRUG_NAMES = ['합성약A', '합성약B', '합성약C'];
const NOISE_PREFIXES = ['', '외래 기록: ', '경과 양호함. ', '병동 안정 중, '];
const NOISE_SUFFIXES = ['', ' (특이사항 없음)', ', 추적 관찰 예정.', '. 불편 호소 없음.'];

const pick = <T,>(rng: () => number, items: readonly T[]): T => items[Math.floor(rng() * items.length)];
const randKo = (rng: () => number, len = 2): string =>
  Array.from({ length: len }, () => String.fromCharCode(0xac00 + Math.floor(rng() * 4000))).join('');
const ASCII_CONNECTOR_CHARS = ['=', '>', '~', '-', '#', '^', '+'] as const;
const randAsciiRun = (rng: () => number): string => {
  const len = 1 + Math.floor(rng() * 3);
  const run = Array.from({ length: len }, () => pick(rng, ASCII_CONNECTOR_CHARS)).join('');
  return run === '-' || run === '~' || run === '=' || run === '>' ? '=>' : run;
};
const randConnector = (rng: () => number): string => {
  const mode = Math.floor(rng() * 6);
  const sym = pick(rng, SYMBOLS);
  if (mode === 0) return ` ${sym} `;
  if (mode === 1) return ` ${sym}${pick(rng, SYMBOLS)} `;
  if (mode === 2) return ` ${randKo(rng, 2)} `;
  if (mode === 3) return `, ${randKo(rng, 2)} `;
  if (mode === 4) return ` (${randKo(rng, 2)}) `;
  return rng() < 0.5 ? randAsciiRun(rng) : ` ${randAsciiRun(rng)} `;
};
const randValue = (rng: () => number): { num: number; text: string } => {
  const mode = Math.floor(rng() * 3);
  if (mode === 0) {
    const whole = 1 + Math.floor(rng() * 80);
    const frac = 1 + Math.floor(rng() * 9);
    const num = Number(`${whole}.${frac}`);
    return { num, text: `${whole}.${frac}` };
  }
  if (mode === 1) {
    const num = 1000 + Math.floor(rng() * 8000);
    return { num, text: num.toLocaleString('en-US') };
  }
  const num = 10 + Math.floor(rng() * 190);
  return { num, text: String(num) };
};
const randUnknownUnit = (rng: () => number): string => {
  const a = String.fromCharCode(0xac00 + Math.floor(rng() * 3000));
  const b = String.fromCharCode(0xac00 + Math.floor(rng() * 3000));
  return `${a}${b}`;
};

const errorViolations = (rawText: string, detail: string, knownDrugs: string[] = []) =>
  verifyNumericFormulationGuard({ rawText, detail, knownDrugs }).violations.filter((v) => v.severity === 'error');

describe('알 수 없는 표기 성질 테스트 (고정 시드)', () => {
  test('검사 v1 <모르는 표기> v2(단위·소수·천 단위 혼합)에서 v1·v2는 error가 없고 없는 숫자는 항상 error다 (220건)', () => {
    const rng = mulberry32(20261227);
    for (let i = 0; i < 220; i += 1) {
      const lab = pick(rng, LAB_NAMES);
      const otherLab = pick(rng, LAB_NAMES.filter((name) => name !== lab));
      const v1 = randValue(rng);
      const v2 = randValue(rng);
      if (v1.num === v2.num) continue;
      const otherVal = 9100 + Math.floor(rng() * 400);
      const missingVal = 9700 + Math.floor(rng() * 200);
      const srcUnit = pick(rng, LAB_UNITS);
      const outUnit = rng() < 0.5 ? srcUnit : '';
      const conn = randConnector(rng);
      const raw = `${lab} ${v1.text}${conn}${v2.text}${srcUnit}, ${otherLab} ${otherVal}`;
      const wrapped = `${pick(rng, NOISE_PREFIXES)}${raw}${pick(rng, NOISE_SUFFIXES)}`;

      expect(errorViolations(raw, `${lab} ${v1.text}${outUnit}`), `v1:${raw}`).toEqual([]);
      expect(errorViolations(raw, `${lab} ${v2.text}${outUnit}`), `v2:${raw}`).toEqual([]);
      expect(errorViolations(wrapped, `${lab} ${v2.text}${outUnit}`), `wrapped:${wrapped}`).toEqual([]);

      expect(errorViolations(raw, `${lab} ${missingVal}${outUnit}`).length, `missing:${raw}`).toBeGreaterThanOrEqual(1);
      expect(errorViolations(raw, `${lab} ${otherVal}`).length, `otherLab:${raw}`).toBeGreaterThanOrEqual(1);
      expect(errorViolations(wrapped, `${lab} ${otherVal}`).length, `otherLabWrapped:${wrapped}`).toBeGreaterThanOrEqual(1);
    }
  });

  test('검사<모르는 표기>v2(다른 줄에 정상 v1)에서 v1·v2는 error가 없고 틀린 값은 error다 (220건)', () => {
    const rng = mulberry32(13579246);
    for (let i = 0; i < 220; i += 1) {
      const lab = pick(rng, LAB_NAMES);
      const otherLab = pick(rng, LAB_NAMES.filter((name) => name !== lab));
      const v1 = 15 + Math.floor(rng() * 60);
      const v2 = v1 + 13 + Math.floor(rng() * 50);
      const otherVal = v2 + 19 + Math.floor(rng() * 40);
      const missingVal = otherVal + 31;
      const conn = randConnector(rng);
      const raw = `${lab} ${v1}\n${lab}${conn}${v2}\n${otherLab} ${otherVal}`;
      const wrapped = `${pick(rng, NOISE_PREFIXES)}${raw}${pick(rng, NOISE_SUFFIXES)}`;

      expect(errorViolations(raw, `${lab} ${v1}`), `v1:${raw}`).toEqual([]);
      expect(errorViolations(raw, `${lab} ${v2}`), `v2:${raw}`).toEqual([]);
      expect(errorViolations(wrapped, `${lab} ${v2}`), `wrapped:${wrapped}`).toEqual([]);

      expect(errorViolations(raw, `${lab} ${missingVal}`).length, `missing:${raw}`).toBeGreaterThanOrEqual(1);
      expect(errorViolations(raw, `${lab} ${otherVal}`).length, `otherLab:${raw}`).toBeGreaterThanOrEqual(1);
    }
  });

  test('약 5mg … <모르는 표기> 8 <모르는 단위>에서 약 8mg는 error가 없고 타약·10배는 error다 (220건)', () => {
    const rng = mulberry32(98765432);
    for (let i = 0; i < 220; i += 1) {
      const drug = DRUG_NAMES[0];
      const otherDrug = DRUG_NAMES[1];
      const d1 = 2 + Math.floor(rng() * 7);
      const d2 = d1 + 3 + Math.floor(rng() * 6);
      const otherDose = 110 + Math.floor(rng() * 90);
      const conn = randConnector(rng);
      const unit = randUnknownUnit(rng);
      const raw = `${drug} ${d1}mg${conn}${d2} ${unit}, ${otherDrug} ${otherDose}mg`;
      const wrapped = `${pick(rng, NOISE_PREFIXES)}${raw}${pick(rng, NOISE_SUFFIXES)}`;

      expect(errorViolations(raw, `${drug} ${d2}mg`, [drug, otherDrug]), `d2:${raw}`).toEqual([]);
      expect(errorViolations(wrapped, `${drug} ${d2}mg`, [drug, otherDrug]), `wrapped:${wrapped}`).toEqual([]);

      expect(errorViolations(raw, `${drug} ${d1 * 10}mg`, [drug, otherDrug]).length, `10x:${raw}`).toBeGreaterThanOrEqual(1);
      expect(errorViolations(raw, `${drug} ${otherDose}mg`, [drug, otherDrug]).length, `otherDrug:${raw}`).toBeGreaterThanOrEqual(1);
      expect(errorViolations(raw, `${otherDrug} ${d2}mg`, [drug, otherDrug]).length, `crossDrug:${raw}`).toBeGreaterThanOrEqual(1);
      expect(errorViolations(wrapped, `${drug} ${d1 * 10}mg`, [drug, otherDrug]).length, `10xWrap:${wrapped}`).toBeGreaterThanOrEqual(1);
    }
  });
});

describe('A·B·C 원칙 구체 사례', () => {
  test('A: 처음 보는 연결 표기와 읽지 못한 묶음은 warning, 정상 묶음 교차값은 error', () => {
    const arrow = verifyNumericFormulationGuard({ rawText: 'Hb 12.1 ▶ 8.3', detail: 'Hb 8.3 g/dL' });
    expect(arrow.violations.filter((v) => v.severity === 'error')).toEqual([]);
    expect(arrow.violations.some((v) => v.severity === 'warning' && v.details?.analyte === 'Hb')).toBe(true);
    expect(errorViolations('재검 Cr⟶2.4', 'Cr 2.4 mg/dL')).toEqual([]);
    expect(errorViolations('Hb 12.1 → 8.3 g/dL', 'Hb 8.3 g/dL')).toEqual([]);
    expect(errorViolations('BUN 41 ▶ 68 mg/dL', 'BUN 68 mg/dL')).toEqual([]);
    expect(errorViolations('CRP=>12.4', 'CRP 12.4 mg/L')).toEqual([]);
    expect(errorViolations('Cr 3.9 ~> 0.8', 'Cr 0.8 mg/dL')).toEqual([]);
    expect(errorViolations('PLT 250 >>> 34', 'PLT 34')).toEqual([]);
    expect(errorViolations('AST\t120\t<40', 'AST 40 U/L 미만')).toHaveLength(1);
    expect(errorViolations('체온 37.5℃, 37.7℃', '체온은 14:20 37.5℃, 18:30 37.7℃로 기록됨')).toEqual([]);
    expect(errorViolations('체온 14:20 37.5℃', '체온 37.5℃')).toEqual([]);
    expect(errorViolations('체온 14:20 37.5℃, 체온 36.8℃', '체온 39.5℃')).toHaveLength(1);
    expect(errorViolations('Hb\n12.1\n8.3\nWBC\n5000', 'Hb 8.3')).toEqual([]);
    expect(errorViolations('Hb\n12.1\n8.3\nWBC\n5000', 'Hb 5000')).toHaveLength(1);
    expect(errorViolations('AST/ALT 120/130', 'AST 130')).toHaveLength(1);
    expect(errorViolations('AST/ALT 30/40/50 U/L', 'AST 30 U/L')).toEqual([]);
    expect(errorViolations('AST/ALT 30/40/50 U/L', 'AST 99 U/L')).toHaveLength(1);
    // 약에 연결되지 않은 용량은 원문 전체의 읽지 못한 숫자와 비교한다
    expect(errorViolations('출혈량 950', '출혈량 950 mL')).toEqual([]);
    expect(errorViolations('출혈량 950', '출혈량 999 mL')).toHaveLength(1);
    // 인용 스팬이 정해지면 그 스팬 안에서만 찾는다
    const scoped = verifyNumericFormulationGuard({
      rawText: 'Hb 12.1\nHb ▶ 8.3',
      spans: [
        { spanId: 'S1', rawExcerpt: 'Hb 12.1' },
        { spanId: 'S2', rawExcerpt: 'Hb ▶ 8.3' },
      ],
      adrRows: [{ term: '빈혈', timeNote: 'Hb 8.3', evidenceSpans: [{ spanId: 'S1', quote: 'Hb 12.1' }] }],
    });
    expect(scoped.violations.some((v) => v.severity === 'error' && v.details?.analyte === 'Hb')).toBe(true);
  });

  test('B: 의견의 체중·신장은 kg/cm 직접 부착만, 단위 없는 묶음 제외, 원문 독립 U 허용', () => {
    expect(errorViolations('일반 경과 기록', '급성신장손상은 2026년 발생')).toEqual([]);
    expect(errorViolations('합성약 A 500mg 투여', '시키는 합성약 A 500mg', ['합성약 A'])).toEqual([]);
    expect(errorViolations('일반 경과 기록', '신장 170cm 확인').map((v) => v.details?.reason)).toEqual(['measure']);
    expect(errorViolations('일반 경과 기록', '백혈구 8.0/8.4/8.4')).toEqual([]);
    expect(errorViolations('heparin 3000 U [IA]', 'heparin 3000 U 투여', ['heparin'])).toEqual([]);
  });

  test('C: 한쪽 개수 단위(/ul) 1000배 허용 및 10배 보류', () => {
    expect(errorViolations('WBC\t4.0~10.0\t10^3/uL\t14.6', 'WBC 14,600/µL')).toEqual([]);
    expect(errorViolations('WBC\t4.0~10.0\t10^3/uL\t14.6', 'WBC 16,400/µL').map((v) => v.details?.analyte)).toEqual(['WBC']);
    expect(errorViolations('WBC 14.6/µL', 'WBC 14,600/µL').map((v) => v.details?.analyte)).toEqual(['WBC']);

    expect(errorViolations('합성약 A 250mg 2정, 합성약 B 50mg', '합성약 C 500mg', ['합성약 A', '합성약 B', '합성약 C'])).toHaveLength(1);
    expect(errorViolations('합성약 A 5mg', '합성약 A 50mg', ['합성약 A'])).toHaveLength(1);
  });

  test('독립 리뷰 회귀: 복합 분모·체중당 속도·묶음 뒤 슬래시·제형·1000배·공백 천단위·낭종·적힌 양', () => {
    // 1. eGFR 복합 분모 & 미귀속 용량 + 미귀속 숫자 오판 방지
    expect(errorViolations('eGFR 45 mL/min/1.73m²', '사구체여과율(eGFR) 45 mL/min/1.73m²')).toEqual([]);
    expect(errorViolations('eGFR 45 mL/min/1.73m²', 'eGFR(CKD-EPI) 45 mL/min')).toEqual([]);
    expect(errorViolations('eGFR 45', '사구체여과율(eGFR) 45 mL/min/1.73m²')).toEqual([]);
    expect(errorViolations('합성약 0.2mg 2회 투여', '2mg 투여')).toHaveLength(1);
    expect(errorViolations('RR 16, 합성약 5mg', '16mg 투여')).toHaveLength(1);
    expect(errorViolations('Cr 121mg/dL, 합성약 40mg', '121mg 투여')).toHaveLength(1);
    expect(errorViolations('EBL 950 cc', 'EBL 950 mL')).toEqual([]);
    // 2. 체중당 속도
    expect(errorViolations('노르에피네프린 0.1 mcg/kg/min', '노르에피네프린 분당 0.1 mcg/kg', ['노르에피네프린'])).toEqual([]);
    expect(errorViolations('노르에피네프린 0.1 mcg/kg/min', '노르에피네프린 0.1 mcg/kg per min', ['노르에피네프린'])).toEqual([]);
    // 3. 묶음 뒤 슬래시
    expect(errorViolations('기저 BP 110/70. 내원 시 AST/ALT 30/40 / BP 120/80.', 'BP 120/80')).toEqual([]);
    expect(errorViolations('기저 Cr 0.9 mg/dL. 내원 시 AST/ALT 30/40 / Cr >1.8 mg/dL.', 'Cr >1.8 mg/dL')).toEqual([]);
    expect(errorViolations('AST/ALT 30/40 / BUN/Cr 20/1.2', 'AST 30, ALT 40, BUN 20, Cr 1.2')).toEqual([]);
    // 4. 제형 수식어 포함 약명
    const extRes = verifyNumericFormulationGuard({
      rawText: '타이레놀 서방형 650mg 투여함.',
      detail: '타이레놀 서방정 650mg',
      suspectRows: [{ drug: '타이레놀 서방형 650mg' }],
    });
    expect(extRes.violations.filter((v) => v.severity === 'error')).toEqual([]);
    expect(errorViolations('합성약 주니어시럽 50mg', '합성약 주니어 50mg', ['합성약 주니어시럽 50mg'])).toEqual([]);
    // 5. 1000배 허용은 /ul 한쪽 단위 한정
    expect(errorViolations('Cr 1.5 mg/dL, CK 2000 U/L', 'Cr 1500, CK 2').length).toBeGreaterThanOrEqual(2);
    // 6. 산문 공백 천단위는 단위가 붙어도 확정하지 않음
    expect(errorViolations('HR 72 110 bpm', 'HR 72')).toEqual([]);
    // 7. 신장 실질 낭종 3cm 통과, 환자 신장 2cm 차단
    expect(errorViolations('신장 실질 부위에 단순 낭종 3cm', '신장 실질 부위에 단순 낭종 3cm')).toEqual([]);
    expect(errorViolations('피부 병변 2cm 관찰됨.', '환자 신장 2cm로 기재됨.').map((v) => v.details?.reason)).toEqual(['measure']);
    // 8. 미인식 단위 용량은 적힌 양(1)으로 비교
    expect(errorViolations('합성약 1그램 투여', '합성약 1 g', ['합성약'])).toEqual([]);
  });

  test('항등 성질: 원문을 그대로 의견으로 쓰면 error가 없다 (320건)', () => {
    const rng = mulberry32(20261228);
    const fragments = [
      'Hb 12.1 g/dL', 'HR 72 110 bpm', 'AST/ALT 30/40 / BP 120/80',
      'eGFR 45 mL/min/1.73m²', 'WBC\t4.0~10.0\t10^3/uL\t14.6',
      '노르에피네프린 0.1 mcg/kg/min', '타이레놀 서방형 650mg 투여함.',
      '합성약 주니어시럽 50mg', '신장 실질 부위에 단순 낭종 3cm',
      'CRP=>12.4', '체온 14:20 37.5℃', '합성약 1그램 투여',
      'Cr 1.5 mg/dL', 'Hb\n12.1\n8.3',
      'Hb\t12.0~16.0 g/dL\t13.0', 'Hb | 12.0~16.0 g/dL | 13.0', 'Hb   12.0~16.0 g/dL   13.0',
      'ALT 17~34 U/L', 'BT는 36.7~37.2℃', 'HR 54~59회/min',
    ];
    const drugs = ['노르에피네프린', '타이레놀 서방형 650mg', '합성약 주니어시럽 50mg', '합성약'];
    for (let i = 0; i < 320; i += 1) {
      const count = 1 + Math.floor(rng() * 4);
      const chosen = Array.from({ length: count }, () => pick(rng, fragments));
      const text = `${chosen.join('\n')}\n기록 ${randConnector(rng)} ${Math.floor(rng() * 100)}`;
      expect(errorViolations(text, text, drugs), text).toEqual([]);
    }
  });

  test('범위 표현은 그 검사에 속한 숫자가 양 끝 모두 있으면 통과하고 타 검사 숫자·없는 숫자는 error다', () => {
    expect(errorViolations('Hb\t12.0~16.0 g/dL\t13.0', 'Hb\t12.0~16.0 g/dL\t13.0')).toEqual([]);
    expect(errorViolations('ALT 17 U/L, 이후 ALT 34 U/L', 'ALT 17~34 U/L')).toEqual([]);
    expect(errorViolations('Hb 12.1', 'Hb 7~8')).toHaveLength(1);
    // 다른 검사의 숫자나 없는 숫자로 만든 범위는 의견에서도 error다
    const astSrc = '2026-03-10 합성약A 500mg 투여. AST 20 U/L, ALT 150 U/L.';
    expect(verifyNumericFormulationGuard({ rawText: astSrc, opinion: 'AST 10~500 U/L' }).violations.filter((v) => v.severity === 'error')).toHaveLength(1);
    expect(verifyNumericFormulationGuard({ rawText: astSrc, opinion: 'AST 20~150 U/L' }).violations.filter((v) => v.severity === 'error')).toHaveLength(1);
    // 활력징후 표의 최솟값·최댓값 범위와 시간별 값 범위 통과
    expect(errorViolations('시각\tBT\tHR\n08:00\t36.7\t54\n12:00\t37.0\t57\n16:00\t37.2\t59', 'BT 36.7~37.2℃, HR 54~59회/min')).toEqual([]);
    const crossSpan = verifyNumericFormulationGuard({
      rawText: 'BT 36.7℃\nBT 37.2℃',
      spans: [
        { spanId: 'S1', rawExcerpt: 'BT 36.7℃' },
        { spanId: 'S2', rawExcerpt: 'BT 37.2℃' },
      ],
      adrRows: [{ term: '발열', timeNote: 'BT는 36.7~37.2℃', evidenceSpans: [{ spanId: 'S1', quote: 'BT 36.7℃' }] }],
    });
    expect(crossSpan.violations.filter((v) => v.severity === 'error')).toEqual([]);
    // 원문에 한쪽 끝만 있어도 error
    expect(errorViolations('BT 36.7℃', 'BT는 36.7~37.2℃')).toHaveLength(1);
  });

  test('최종 리뷰 회귀: 복합 분모 뒤 슬래시 용량, 산문 관측 범위, 범위 앞 공백 천단위', () => {
    // 2. 복합 분모 경계 제거 후에도 eGFR은 통과하고 실제 속도 오류는 차단
    expect(errorViolations('합성약A 10 mg/hr 투여.', '합성약A 100 mg/hr / IV', ['합성약A'])).toHaveLength(1);
    expect(errorViolations('eGFR 45 mL/min/1.73m²', '사구체여과율(eGFR) 45 mL/min/1.73m²')).toEqual([]);
    // 3. 원문 관측 범위는 양 끝을 후보로 보존하고 괄호 참고범위는 제외
    expect(errorViolations('입원 시 AST 40 U/L, 이후 AST 120~150 U/L 상승', 'AST 120 U/L')).toEqual([]);
    expect(errorViolations('입원 시 AST 40 U/L, 이후 AST 120~150 U/L 상승', 'AST 150 U/L')).toEqual([]);
    expect(errorViolations('Hb 12.1 (12.0~16.0)', 'Hb 16')).toHaveLength(1);
    expect(errorViolations('PLT 80 150~450', 'PLT 80')).toEqual([]);
  });
});
