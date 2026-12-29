import { compileUnitToken } from './numericEvidence';

/** 슬래시 양쪽의 수평 공백(줄바꿈·탭 제외)을 허용하는 구분자 패턴. */
const SLASH_SEP_SRC = compileUnitToken('/');

/** 단위 뒤에 영문자·숫자·밑줄이 바로 붙는 영문 단어(예: mg/liter)를 제외한다. */
const UNIT_END_BOUNDARY_SRC = String.raw`(?![A-Za-z0-9_])`;

/**
 * 부피 분모: L, dL, mL, uL/µL/μL, mm3/mm³.
 * 시간(min, h, hr, day), 체중(kg), 빈도(회/분)는 배제해 약물 속도·체중당 용량·빈도를 잡지 않는다.
 */
const VOLUME_DENOM_SRC = String.raw`(?:[dmuµμ]?L|mm[3³])`;

/** 개수/부피 선행 슬래시 단위의 부피 분모: /uL, /µL, /μL, /mm3, /mm³. */
const COUNT_VOLUME_DENOM_SRC = String.raw`(?:[uµμ]L|mm[3³])`;

/**
 * SI 접두사 + 기본 단위 분자:
 * - 질량: g, mg, ug/µg/μg/mcg, ng, pg, fg (체중 단위 kg 제외)
 * - 몰/당량/삼투압: mol, Eq, Osm
 * - 효소/역가/촉매: IU, U, kat
 */
const COMPOUND_NUMERATOR_SRC = String.raw`(?:(?:mc|[fpnumµμ])?(?:g|mol)|[mnpuµμ]?Eq|m?Osm|(?:mc|[kmuµμ])?(?:IU|U)|[numµμ]?kat)`;

/** 질량/부피, 몰/부피 등 구조가 명확한 분수형 검사 단위와 선행 슬래시 개수 단위를 구성한다. */
const COMPOUND_LAB_UNIT_SRC = String.raw`(?:${COMPOUND_NUMERATOR_SRC}${SLASH_SEP_SRC}${VOLUME_DENOM_SRC}|\/[^\S\r\n\t]*${COUNT_VOLUME_DENOM_SRC})${UNIT_END_BOUNDARY_SRC}`;

/** 분수형으로 합성하지 않는 단일 스칼라 기본 검사 단위. */
const SCALAR_BASE_UNIT_TOKENS = ['%', 'mmHg', 'bpm', '℃', '°C'] as const;

/** 명시적 단위 목록(긴 토큰 우선)과 공용 분수형 검사 단위 패턴을 하나의 비캡처 정규식 소스로 결합한다. */
export function buildLabUnitSource(extraUnits: readonly string[] = []): string {
  const literals = [...new Set([...extraUnits, ...SCALAR_BASE_UNIT_TOKENS])]
    .sort((a, b) => b.length - a.length)
    .map(compileUnitToken);
  return [...literals, COMPOUND_LAB_UNIT_SRC].join('|');
}

export const BASE_LAB_UNIT_SRC = buildLabUnitSource();

const COMPOUND_LAB_UNIT_AT_RE = new RegExp(`^(?:${COMPOUND_LAB_UNIT_SRC})`, 'i');

/** 지정 위치부터 질량·몰·역가/부피 형태의 공용 검사·농도 단위(예: mg/dL, mg / dL, mcg/mL)가 시작되는지 판별한다. */
export function isCompoundLabUnitAt(text: string, index: number): boolean {
  return index >= 0 && index < text.length && COMPOUND_LAB_UNIT_AT_RE.test(text.slice(index, index + 48));
}
