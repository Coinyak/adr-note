import type { ReportConfig } from '../types/adr';

export interface EvalToolSelection {
  who: boolean;
  kor: boolean;
  naranjo: boolean;
  ctcae: boolean;
}

export const ALL_EVAL_TOOLS: EvalToolSelection = { who: true, kor: true, naranjo: true, ctcae: true };

/**
 * 사용자가 선택한 평가 도구 표시 범위를 반환한다.
 * 내부 인과성 계산은 모든 척도를 유지하되 표·의견·완료 메시지는 이 선택을 따른다.
 */
export function resolveEvalToolSelection(
  reportConfig?: Pick<ReportConfig, 'evalTools'> | null,
): EvalToolSelection {
  if (!reportConfig?.evalTools) return { ...ALL_EVAL_TOOLS };
  return {
    who: Boolean(reportConfig.evalTools.who),
    kor: Boolean(reportConfig.evalTools.kor),
    naranjo: Boolean(reportConfig.evalTools.naranjo),
    ctcae: Boolean(reportConfig.evalTools.ctcae),
  };
}

export function selectedPairGradeParts(
  pair: { who: string; kor: string; naranjo: string; ctcae?: string },
  tools: EvalToolSelection,
  format: {
    who: (value: string) => string;
    naranjo: (value: string) => string;
  },
): string[] {
  return [
    tools.who ? `WHO-UMC ${format.who(pair.who)}` : '',
    tools.kor ? `한국형 ${pair.kor}` : '',
    tools.naranjo ? `Naranjo ${format.naranjo(pair.naranjo)}` : '',
    tools.ctcae && pair.ctcae ? `CTCAE ${pair.ctcae}` : '',
  ].filter(Boolean);
}
