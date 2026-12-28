import {
  KAERS_DRUG_ACTIONS,
  KAERS_OUTCOMES,
  KAERS_RECHALLENGE_OPTS,
  KAERS_SAE_OPTS,
} from '../constants/kaers';

/** 값 전체가 이 표현과 같을 때만 선택지로 바꾼다. '회복 여부 불명'처럼 목록에 없는 문장은 뜻을 추측하지 않는다. */
type Aliases = Readonly<Record<string, readonly string[]>>;

const UNKNOWN_WORDS = ['모름', '미상', '불명', '알 수 없음', '확인되지 않음', '기록 없음', '미기재'] as const;

const OUTCOME_ALIASES: Aliases = {
  '회복됨': ['회복', '완치', '소실'],
  '회복중': ['호전', '호전됨', '호전 중'],
  '회복되지 않음': ['미회복', '회복 안됨', '호전 없음', '호전되지 않음', '호전 안됨', '미호전'],
  '회복되었으나 후유증 남음': ['후유증 남음'],
  '치명적(사망)': ['사망', '치명적'],
  '알 수 없음': UNKNOWN_WORDS,
};
const DRUG_ACTION_ALIASES: Aliases = {
  '투여중지': ['중단', '중지', '투여 중단', '투약 중단', '약물 중단'],
  '용량감소': ['감량'],
  '용량증가': ['증량'],
  '용량변경없음': ['유지', '용량 유지', '변경 없음'],
  '해당사항 없음': ['해당 없음'],
  '알 수 없음': UNKNOWN_WORDS,
};
const RECHALLENGE_ALIASES: Aliases = {
  '재투여하지 않음': ['미시행', '재투여 안함', '재투여 없음'],
  '재투여함 - 결과 모름': ['결과 모름'],
  '모름': UNKNOWN_WORDS,
};

/** 띄어쓰기와 하이픈만 다른 표기는 같은 값으로 본다. */
function keyOf(value: string): string {
  return value.normalize('NFKC').replace(/[\s\-–—]+/g, '');
}

function pickOption(value: string, options: readonly string[], aliases: Aliases): string | undefined {
  const key = keyOf(value);
  return options.find((option) => [option, ...(aliases[option] ?? [])].some((word) => keyOf(word) === key));
}

const seriousAs = (...kinds: string[]) => kinds.flatMap((kind) => [kind, `중대 (${kind})`]);
const SAE_ALIASES: Aliases = {
  '중대 (사망)': seriousAs('사망'),
  '중대 (생명위협)': seriousAs('생명위협', '생명을 위협함'),
  '중대 (입원/연장)': seriousAs('입원', '입원/연장', '입원 연장', '입원/입원연장', '입원·입원기간 연장'),
  '중대 (장애/기능저하)': seriousAs('장애', '장애/기능저하'),
  '중대 (선천적 기형)': seriousAs('선천적 기형', '선천성 기형'),
  '중대 (의학적으로 중요)': ['중대', ...seriousAs('의학적으로 중요', '의학적 중요')],
};
const CELLS = {
  sae: { options: KAERS_SAE_OPTS, aliases: SAE_ALIASES, empty: '' },
  outcome: { options: KAERS_OUTCOMES, aliases: OUTCOME_ALIASES, empty: '' },
  action: { options: KAERS_DRUG_ACTIONS, aliases: DRUG_ACTION_ALIASES, empty: '알 수 없음' },
  rechallenge: { options: KAERS_RECHALLENGE_OPTS, aliases: RECHALLENGE_ALIASES, empty: '모름' },
} as const;
export type KaersField = keyof typeof CELLS;

/** 선택지를 쓰는 표의 칸. adrRows.action은 서술 칸이라 넣지 않는다. */
export const KAERS_TABLE_FIELDS: Readonly<Record<'adrRows' | 'suspectRows' | 'concomRows', readonly KaersField[]>> = {
  adrRows: ['outcome', 'sae'],
  suspectRows: ['action', 'rechallenge'],
  concomRows: ['action'],
};

/** 선택지로 읽히면 선택지로 바꾸고, 아니면 AI가 쓴 문구를 그대로 남긴다. 빈 답만 기본값이 된다. */
function normalizeWith(field: KaersField) {
  const { options, aliases, empty } = CELLS[field];
  return (raw: unknown): string => {
    const value = typeof raw === 'string' ? raw.trim() : '';
    return value ? pickOption(value, options, aliases) ?? value : empty;
  };
}

export const normalizeSae = normalizeWith('sae');
export const normalizeOutcome = normalizeWith('outcome');
export const normalizeDrugAction = normalizeWith('action');
export const normalizeRechallenge = normalizeWith('rechallenge');

/** 선택지로 읽을 수 없어 문구 그대로 남은 값. 판단 규칙은 이 값을 '알 수 없음'으로 본다. */
export function isKeptValue(field: KaersField, value: string | undefined): boolean {
  const text = (value ?? '').trim();
  return Boolean(text) && !pickOption(text, CELLS[field].options, CELLS[field].aliases);
}

/**
 * 선택지로 읽히지 않는 문구는 공식 형태인 '중대 (…)'일 때만 중대다.
 * 그 밖의 문구('중대 아님', '경미')는 중대도 비중대도 아닌 미확인이다.
 */
export function saeKind(value: string | undefined): 'serious' | 'non-serious' | 'unknown' {
  const text = (value ?? '').trim();
  const option = pickOption(text, KAERS_SAE_OPTS, SAE_ALIASES);
  if (option) return option === '비중대' ? 'non-serious' : 'serious';
  return /^중대\s?[(（]/.test(text) ? 'serious' : 'unknown';
}

/**
 * 중대한 선택지·별칭의 선택지 이름. 입원·사망 같은 세부 기준은 여기서만 읽는다.
 * 선택지 밖의 '중대 (…)'는 괄호 안의 부정을 알 수 없어 중대라는 것만 알리고 빈 문자열을 준다.
 */
export function seriousText(value: string | undefined): string {
  const option = pickOption((value ?? '').trim(), KAERS_SAE_OPTS, SAE_ALIASES);
  return option && option !== '비중대' ? option : '';
}
