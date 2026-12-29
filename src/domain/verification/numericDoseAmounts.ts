import { RATE_TIME_UNITS } from '../../utils/clinicalInvariantRules.mjs';

const IN_BASE_UNIT: Record<string, [factor: number, unit: string]> = {
  g: [1000, 'mg'],
  mcg: [0.001, 'mg'],
  'g/ml': [1000, 'mg/ml'],
  'mcg/ml': [0.001, 'mg/ml'],
};
const RATE_TIME_TO_HOUR = new Map(RATE_TIME_UNITS);
const RATE_SUFFIX_RE = new RegExp(
  `^(.*?)\\/(?:(kg)\\/)?(${[...RATE_TIME_TO_HOUR.keys()].sort((a, b) => b.length - a.length).join('|')})$`,
  'i',
);
/** 정 수·횟수를 곱한 값으로 볼 배수. */
const MULTIPLES = [0.5, 2, 3, 4, 5, 6, 7, 8, 9, 12];

export interface DoseFact {
  normalized: string;
  raw: string;
  start: number;
  end: number;
  /** 단위를 맞춘 적힌 양(시간 분모 제외). 복합제는 성분별로 하나씩이다. */
  amounts: number[];
  /** 단위 환산 전 원문·의견에 적힌 숫자 그대로. */
  rawAmounts: number[];
  unit: string;
  /** 주입 속도이면 시간당으로 환산한 양과 단위(`/kg` 포함). */
  rate?: { amounts: number[]; unit: string };
  /** 분수 바이알·정제 등 원문 용량에서 산출된 실투여 파생값. */
  derived?: boolean;
}

export const tidy = (value: number) => Number(value.toPrecision(10));
const keyOf = (amounts: readonly number[]) => [...amounts].sort((a, b) => a - b).join('/');

export function parseDoseAmountAndUnit(normalized: string): {
  amounts: number[];
  rawAmounts: number[];
  unit: string;
  canonical: string;
  rate?: { amounts: number[]; unit: string };
} {
  const [, numbers = '', suffix = ''] = normalized.match(/^([\d./]*\d)(\D*)/) ?? [];
  const rawAmounts = numbers.split('/').map((value) => tidy(Number(value)));
  const rateMatch = suffix.match(RATE_SUFFIX_RE);
  if (rateMatch) {
    const [, rawNumUnit, kg, rawTime] = rateMatch;
    const [numFactor, baseNumUnit] = IN_BASE_UNIT[rawNumUnit] ?? [1, rawNumUnit];
    const timeFactor = RATE_TIME_TO_HOUR.get(rawTime.toLowerCase()) ?? 1;
    const baseAmounts = rawAmounts.map((value) => tidy(value * numFactor));
    const rateAmounts = baseAmounts.map((value) => tidy(value * timeFactor));
    const rateUnit = `${baseNumUnit}${kg ? '/kg' : ''}/hr`;
    return {
      amounts: baseAmounts,
      rawAmounts,
      unit: baseNumUnit,
      canonical: `${rateAmounts.join('/')}${rateUnit}`,
      rate: { amounts: rateAmounts, unit: rateUnit },
    };
  }
  const [factor, unit] = IN_BASE_UNIT[suffix] ?? [1, suffix];
  const amounts = rawAmounts.map((value) => tidy(value * factor));
  return { amounts, rawAmounts, unit, canonical: normalized };
}

export function doseUnitConversion(unitNorm: string): [factor: number, unit: string] {
  return IN_BASE_UNIT[unitNorm] ?? [1, unitNorm];
}

/** 같은 양이 적혀 있는지 본다. 양쪽 모두 속도면 환산된 속도끼리, 한쪽에만 있으면 적힌 양과 단위로 비교한다. */
export function recordedIn(facts: readonly DoseFact[], { amounts, unit, rate }: DoseFact): boolean {
  return facts.some((item) => {
    if (rate && item.rate) return item.rate.unit === rate.unit && keyOf(item.rate.amounts) === keyOf(rate.amounts);
    if (item.unit && unit && item.unit !== unit) return false;
    return keyOf(item.amounts) === keyOf(amounts)
      || (amounts.length === 1 && [...item.amounts, tidy(item.amounts.reduce((sum, value) => sum + value, 0))].includes(amounts[0]));
  });
}

export type DoseAmbiguityReason = 'other_drug' | 'multiple_doses';

/** 단위·속도 기준으로 정규화된 용량 동일성 키(복합제와 단일 성분은 순서 무관하게 구분한다). */
function doseEquivalenceKey({ amounts, unit, rate }: DoseFact): string {
  return rate ? `rate|${rate.unit}|${keyOf(rate.amounts)}` : `amt|${unit}|${keyOf(amounts)}`;
}

/** 단위·속도 정규화 후 서로 구별되는 용량 사실의 개수를 센다. */
export function countDistinctDoses(facts: readonly DoseFact[]): number {
  return new Set(facts.map(doseEquivalenceKey)).size;
}

/** 현재 약과 동일성이 확인되지 않은 다른 약 이름이 목록이나 귀속 용량에 있는지 본다. */
export function hasOtherDrugIn(
  grounding: { drugs: readonly string[]; facts: ReadonlyArray<{ drug?: string }> },
  drug: string,
  sameDrug: (left: string, right: string) => boolean,
): boolean {
  return grounding.drugs.some((name) => !sameDrug(name, drug))
    || grounding.facts.some((item) => Boolean(item.drug) && !sameDrug(item.drug!, drug));
}

export function ambiguousDoseMessage(fieldLabel: string, raw: string, reason?: DoseAmbiguityReason): string {
  return reason === 'multiple_doses'
    ? `${fieldLabel}의 용량('${raw}') 외에도 원문에 구별되는 용량이 여러 개 있습니다. 값을 유지했으니 어떤 용량인지 확인하세요.`
    : `${fieldLabel}의 용량('${raw}')은 원문에 있으나 같은 문맥의 다른 약물과 혼동될 수 있습니다. 값을 유지했으니 귀속을 확인하세요.`;
}

/** 같은 약의 용량을 정 수·횟수만큼 곱한 값이면 계산식을 돌려준다. 양쪽 모두 속도이면 배수 계산을 적용하지 않는다. */
export function calculationOf({ amounts, unit, rate }: DoseFact, own: readonly DoseFact[], usable: readonly DoseFact[]): string | undefined {
  const bases = (own.length > 0 ? own : usable).filter((item) => !item.derived && !(rate && item.rate) && item.unit === unit && item.amounts.length === 1);
  const isTimes = (item: DoseFact, times: number) => amounts.length === 1 && tidy(item.amounts[0] * times) === amounts[0];
  // 10배는 자릿수를 틀린 값과 구분할 수 없다.
  if (bases.some((item) => isTimes(item, 10))) return undefined;
  return bases.flatMap((item) => MULTIPLES.filter((times) => isTimes(item, times)).map((times) => `${item.raw} × ${times}`))[0];
}
