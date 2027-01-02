import { createBlankCase, DEFAULT_REPORT_CONFIG } from '../../src/data/seedCases';
import { parseAdrUpdateResponse } from '../../src/domain/adrUpdate';
import type { AdrCase } from '../../src/types/adr';
import { DEFAULT_REVIEW_REQUEST } from '../../src/utils/clearedCells';
import { callReviewAi, type ReviewAiCallOptions } from '../../src/workspace/ai/reviewAiCall';
import { applyCaseCausalityFromFacts } from '../../src/workspace/caseCausality';
import { applyParsedReview } from '../../src/workspace/reviewResult';
import fixture from './cases.json';
import { rowVerdict, type RowResult } from './score';

export interface SeriousnessCase {
  id: string;
  category: string;
  /** 가상의 AI(scriptedModel)가 표에 적는 약. */
  drug?: string;
  source: string;
  rows: Array<{ match: string[]; expected: 'serious' | 'non-serious' }>;
  basis: string;
}

export const SERIOUSNESS_CASES = fixture.cases as SeriousnessCase[];

export type Variant = 'short' | 'long';
export interface ModelRequest {
  systemPrompt: string;
  userPrompt: string;
  reasoningEffort?: string;
  injectStreamReviewBrief?: boolean;
}
export type AskModel = (request: ModelRequest) => Promise<string>;

/** 앱의 리뷰 버튼이 보내는 기본 요청과 같은 문장. */
export const REVIEW_REQUEST = DEFAULT_REVIEW_REQUEST;

const VISITS_EACH_SIDE = 24;

/** 중대성과 무관한 외래 기록. 앱이 긴 원문 경로(8,000자 초과)를 타게 하고 핵심 기록을 가운데에 묻는다. */
function routineVisit(index: number, year: number): string {
  const month = String((index % 12) + 1).padStart(2, '0');
  const day = String((index * 7) % 27 + 1).padStart(2, '0');
  return [
    `${year}-${month}-${day} 외래경과 작성과: 가정의학과`,
    'S) 특별한 불편 없음. 식사와 수면 양호함. 규칙적으로 걷기 운동 중.',
    `O) BP ${118 + (index % 5)}/${72 + (index % 4)} HR ${70 + (index % 8)} BT 36.${4 + (index % 4)} 체중 변화 없음.`,
    'A) 고혈압 조절 양호.',
    'P) 암로디핀 5mg 1일 1회 유지. 저염식과 운동 지속하도록 설명함. 다음 정기 방문 안내함.',
  ].join('\n');
}

export function sourceOf(item: SeriousnessCase, variant: Variant): string {
  if (variant === 'short') return item.source;
  const visits = (year: number) => Array.from({ length: VISITS_EACH_SIDE }, (_, index) => (
    routineVisit(index, year + Math.floor(index / 12))));
  return [...visits(2024), item.source, '이전 병원 기록 사본', ...visits(2022)].join('\n\n');
}

function caseOf(item: SeriousnessCase, variant: Variant): AdrCase {
  const source = sourceOf(item, variant);
  return {
    ...createBlankCase(), id: `eval_${item.id}_${variant}`, isBlank: false, detail: source,
    rawEmr: variant === 'long' ? source : '',
  };
}

/** 앱의 실제 프롬프트·파서·검증·표 반영·규칙 계산을 그대로 거친다. AI 호출만 바꿔 끼운다. */
export async function runReview(working: AdrCase, ask: AskModel, userPrompt = REVIEW_REQUEST) {
  const live = async (request: ModelRequest) => ({
    ok: true as const,
    data: { reply: await ask(request), providerUsed: 'eval', modelUsed: 'eval', phiMasked: false },
  });
  const options = {
    working, userPrompt, reportConfig: DEFAULT_REPORT_CONFIG, caseRules: [], policy: 'clinical',
    skipLiterature: true, userRefs: [], pathBCases: [], evidence: [], confirmedAnswers: [],
    llmConfig: { provider: 'openAiApi', model: 'eval', reasoningEffort: 'auto' }, providerStatuses: [],
    signal: new AbortController().signal, reportProgress: () => undefined, onAttempt: () => undefined,
    prepareChatSession: async () => ({ send: live }),
    callAiWithAdrJsonRetry: async (request: ModelRequest) => {
      const first = await live(request);
      const parsed = parseAdrUpdateResponse(first.data.reply);
      if (parsed.ok) return { live: first, parsed, session: { send: live } };
      const retry = await live({ ...request, systemPrompt: `${request.systemPrompt}\n\n[형식 재요청]\n직전 응답에 올바른 \`\`\`adr-update JSON 블록이 누락되었거나 파싱에 실패했습니다. 반드시 유효한 JSON만 \`\`\`adr-update 코드블록으로 포함하세요.` });
      return { live: retry, parsed: parseAdrUpdateResponse(retry.data.reply), session: { send: live } };
    },
  } as unknown as ReviewAiCallOptions;
  const { parsed, verification } = await callReviewAi(options);
  if (!parsed?.ok) return null;
  const aiRows = structuredClone(parsed.data.adrRows ?? []);
  const applied = applyParsedReview({
    working, parsed, sourceDetail: working.detail, sourceRawEmr: working.rawEmr, reportProgress: () => undefined,
  });
  const final = await applyCaseCausalityFromFacts(
    applied.working, 'clinical', DEFAULT_REPORT_CONFIG, undefined, {
      recomputePairs: !applied.hasNewAiPairs,
      newAiReview: true,
      ...(applied.aiCaseWho ? { aiCaseWho: applied.aiCaseWho } : {}),
    },
  );
  return { aiRows, final, held: applied.confirmProposals, warnings: applied.guardrailWarnings, violations: verification?.violations ?? [] };
}

/** 표에 남는 중대성을 채점한다. */
export async function runSeriousnessCase(item: SeriousnessCase, variant: Variant, ask: AskModel): Promise<RowResult[]> {
  const result = await runReview(caseOf(item, variant), ask);
  return item.rows.map((row) => ({
    caseId: item.id, variant, expected: row.expected,
    ai: result ? rowVerdict(result.aiRows, row) : 'failed-reply',
    final: result ? rowVerdict(result.final.adrRows, row) : 'failed-reply',
  }));
}

/** 정해 둔 중대성으로 답하는 가상의 AI. 앱의 후처리가 결과를 구하거나 망치는지 따로 볼 때 쓴다. */
export function scriptedModel(item: SeriousnessCase, saeOf: (expected: 'serious' | 'non-serious') => string): AskModel {
  const adrRows = item.rows.map((row) => ({ term: row.match[0], startDate: '', endDate: '', outcome: '회복됨', sae: saeOf(row.expected), action: '' }));
  const data = { adrRows, suspectRows: [{ drug: item.drug ?? '' }], concomRows: [], opinion: `${item.drug} 투여 후 발생한 이상반응으로 평가하였다.` };
  return async () => `\`\`\`adr-update\n${JSON.stringify(data)}\n\`\`\``;
}
