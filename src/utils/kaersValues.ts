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

function normalizeWith(
  options: readonly string[],
  aliases: Aliases,
  fallback: { empty: string; unmatched: string },
  describe: (value: string) => string,
) {
  return (raw: unknown, warnings: string[], label: string): string => {
    const value = typeof raw === 'string' ? raw.trim() : '';
    if (!value) return fallback.empty;
    const option = pickOption(value, options, aliases);
    if (option) return option;
    warnings.push(`${label} ${describe(value)} 확인 필요`);
    return fallback.unmatched;
  };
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
export const normalizeSae = normalizeWith(
  KAERS_SAE_OPTS, SAE_ALIASES, { empty: '', unmatched: '' }, (value) => `중대성("${value}")`,
);

/** 이상반응의 회복 결과. label은 `이상반응 "발진"`처럼 경고 앞에 붙는 대상이다. */
export const normalizeOutcome = normalizeWith(
  KAERS_OUTCOMES, OUTCOME_ALIASES, { empty: '', unmatched: '' }, (value) => `회복여부("${value}")`,
);
export const normalizeDrugAction = normalizeWith(
  KAERS_DRUG_ACTIONS, DRUG_ACTION_ALIASES, { empty: '알 수 없음', unmatched: '알 수 없음' }, (value) => `투여 조치("${value}")`,
);
export const normalizeRechallenge = normalizeWith(
  KAERS_RECHALLENGE_OPTS, RECHALLENGE_ALIASES, { empty: '모름', unmatched: '모름' }, (value) => `재투여 여부("${value}")`,
);
