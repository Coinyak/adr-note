import { extractJsonFromReply } from '../../src/workspace/ai/longEmrPipelineSupport';
import type { PipelineStageKind } from './types';

/** 평가 전용 원시 JSON 추출기 (`adr-update` 펜스 우선, 없으면 `json` 펜스). */
export function extractRawAdrJsonObject(rawReply: string): Record<string, unknown> | null {
  const adrMatch = rawReply.match(/```adr-update\s*([\s\S]*?)```/i);
  const jsonMatch = !adrMatch ? rawReply.match(/```json\s*([\s\S]*?)```/i) : null;
  const block = adrMatch ?? jsonMatch;
  if (!block) return extractJsonFromReply<Record<string, unknown>>(rawReply);
  return extractJsonFromReply<Record<string, unknown>>(block[0]);
}

function isObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

/**
 * 요청 프롬프트 문구와 응답 JSON 스키마로 호출 단계를 판별한다.
 */
export function classifyCallStage(input: {
  userPrompt?: string;
  systemPrompt?: string;
  rawReply?: string;
  sawMapOrExtract?: boolean;
  sawStepC?: boolean;
  /** 직전 Step C 응답이 공란·형식 실패였는지(과거 로그에서 stepC_retry와 repair 구분용). */
  prevStepCFailed?: boolean;
  sawSinglePrimary?: boolean;
  hasAdrUpdateFence?: boolean;
  variant?: 'short' | 'long';
  callIndex?: number;
}): PipelineStageKind {
  const prompt = `${input.systemPrompt ?? ''}\n${input.userPrompt ?? ''}`;
  const reply = String(input.rawReply ?? '');
  const hasFence = input.hasAdrUpdateFence ?? /```adr[-\u2010-\u2015]update/i.test(reply);
  const parsed = hasFence
    ? (extractRawAdrJsonObject(reply) ?? extractJsonFromReply<Record<string, unknown>>(reply))
    : extractJsonFromReply<Record<string, unknown>>(reply);

  // 1) 프롬프트 고유 마커 우선 (실시간 실행기·프롬프트가 보존된 로그)
  if (prompt.includes('[검토의견 단독 보완]')) return 'opinionRecovery';
  if (prompt.includes('바뀌었다. 다시 평가한 근거')) return 'opinionFix';
  if (prompt.includes('앞에서 같은 기록을 평가한 답')) return 'recheck';
  if (prompt.includes('당신은 ADR 추출 결과의 국소 수리기다')) return 'repair';
  if (prompt.includes('당신은 ADR 보고서 검토의견 합성기다')) {
    return prompt.includes('[형식 재요청]') || input.sawStepC ? 'stepC_retry' : 'stepC_opinion';
  }
  if (prompt.includes('[형식 재요청]')) {
    return input.sawMapOrExtract && !prompt.includes('adr-update') ? 'stepC_retry' : 'single_retry';
  }
  if (prompt.includes('당신은 환자 기록에서 사건의 시각을 찾는 정리자다')) return 'map';
  if (prompt.includes('당신은 임상약물감시 추출기다')) return 'stepA_extract';
  if (input.sawMapOrExtract && (prompt.includes('```adr-update') || prompt.includes('adr-update JSON'))) {
    return 'single_fallback';
  }

  // 2) 저장된 응답 JSON 스키마 판별 (프롬프트가 축약/미기록된 오프라인 아티팩트용)
  if (isObject(parsed)) {
    const keys = Object.keys(parsed);
    const hasTimeline = Array.isArray(parsed.timeline);
    const hasTableRows = Array.isArray(parsed.adrRows)
      || Array.isArray(parsed.suspectRows)
      || Array.isArray(parsed.concomRows)
      || Array.isArray(parsed.drugRows)
      || Array.isArray(parsed.drugs);
    const hasOpinion = typeof parsed.opinion === 'string';
    const hasPairs = Array.isArray(parsed.pairs);
    const hasWho = typeof parsed.who === 'string';
    const hasCausality = isObject(parsed.causality);
    const hasCheck = typeof parsed.check === 'string' || Array.isArray(parsed.check);
    const isRecheckPairs = Array.isArray(parsed.pairs)
      && parsed.pairs.length > 0
      && parsed.pairs.every((p) => isObject(p) && ('check' in p || 'reaction' in p) && !('korItems' in p) && !('naranjoItems' in p));
    const hasSentences = Array.isArray(parsed.sentences);

    if (hasSentences && keys.every((k) => k === 'sentences' || k === 'note' || k === 'reason')) {
      return 'opinionFix';
    }
    if ((hasCheck && (hasWho || hasPairs || typeof parsed.grade === 'string')) || (isRecheckPairs && !hasOpinion && !hasTableRows)) {
      return 'recheck';
    }
    if (hasTimeline && !hasTableRows && !hasOpinion && !hasPairs && !hasWho) {
      return 'map';
    }
    if (hasTableRows && !hasOpinion && !hasPairs && !hasWho && !hasCausality && !hasFence) {
      return 'stepA_extract';
    }
    if (!hasTableRows && (hasPairs || hasOpinion || hasWho) && !hasFence) {
      if (!input.sawStepC) return 'stepC_opinion';
      return input.prevStepCFailed ? 'stepC_retry' : 'repair';
    }
    if (hasFence || (hasTableRows && (hasOpinion || hasCausality || hasWho))) {
      if (input.sawMapOrExtract) return 'single_fallback';
      return input.sawSinglePrimary ? 'single_retry' : 'single_primary';
    }
  }

  if (hasFence) {
    if (input.sawMapOrExtract) return 'single_fallback';
    return input.sawSinglePrimary ? 'single_retry' : 'single_primary';
  }
  if (prompt.includes('adr-update')) {
    if (input.sawMapOrExtract) return 'single_fallback';
    return input.sawSinglePrimary ? 'single_retry' : 'single_primary';
  }
  if (input.variant === 'short' && input.callIndex === 0) {
    return 'single_primary';
  }
  if (input.variant === 'short' && input.sawSinglePrimary && !input.sawMapOrExtract) {
    return 'single_retry';
  }
  return 'unknown';
}
