import { expect } from 'vitest';
import { DEFAULT_REPORT_CONFIG } from '../../data/seedCases';
import type { AdrCase, LlmConfig } from '../../types/adr';
import { parseAdrUpdateResponse, type ParsedAdrUpdate } from '../../domain/adrUpdate';
import { buildPatientMeasureGrounding, confirmedCaseText, deriveKnownDrugs, validatePatientNumericFields } from '../../domain/verification/numericEvidence';
import { verifyNumericFormulationGuard } from '../../domain/verification/numericGuard';
import { callReviewAi } from '../../workspace/ai/reviewAiCall';
import { sanitizeNumericParsedReview, type ParsedReview } from '../../workspace/ai/reviewReplySpans';
import { applyParsedReview, dropUnsupportedScores } from '../../workspace/reviewResult';

const cloudConfig: LlmConfig = {
  provider: 'openAiApi', model: '', ollamaLocalUrl: 'http://127.0.0.1:11434',
  ollamaCloudUrl: 'https://ollama.com', customBaseUrl: '', maskPhiForCloud: false,
  confirmPhiBeforeSend: false, enabledProviders: [], visibleModels: {}, reasoningEffort: 'auto',
};

/** 고정 응답으로 앱의 리뷰 경로(호출·검증·보류·적용)를 끝까지 실행한다. */
export async function runReviewPath(working: AdrCase, replyData: Record<string, unknown>) {
  const reply = '```adr-update\n' + JSON.stringify(replyData) + '\n```';
  const rawParsed = parseAdrUpdateResponse(reply);
  expect(rawParsed.ok).toBe(true);
  if (!rawParsed.ok) throw new Error('parse failed');
  const parsed: Extract<ReturnType<typeof parseAdrUpdateResponse>, { ok: true }> = rawParsed;
  const result = await callReviewAi({
    working,
    userPrompt: '리뷰해 주세요.',
    reportConfig: DEFAULT_REPORT_CONFIG,
    caseRules: [],
    policy: 'clinical',
    userRefs: [],
    pathBCases: [],
    evidence: [],
    confirmedAnswers: [],
    llmConfig: cloudConfig,
    providerStatuses: [],
    signal: new AbortController().signal,
    reportProgress: () => undefined,
    onAttempt: () => undefined,
    callAiWithAdrJsonRetry: async () => ({
      live: { ok: true, data: { reply, providerUsed: 'synthetic', phiMasked: false } },
      parsed,
    }),
  });
  expect(result.parsed?.ok).toBe(true);
  if (!result.parsed?.ok) throw new Error('verification result missing');
  const applied = applyParsedReview({
    working,
    parsed: result.parsed,
    sourceDetail: working.detail,
    sourceRawEmr: working.rawEmr,
    reportProgress: () => undefined,
  });
  return { result, applied };
}

/** 리뷰 경로가 쓰는 보류 단계만 차례로 실행해, 근거 없는 값이 빠진 제안과 사유를 돌려준다. */
export function holdUngroundedNumbers(working: AdrCase, data: ParsedAdrUpdate): { data: ParsedAdrUpdate; warnings: string[] } {
  const rawText = [working.rawEmr, working.detail].join('\n');
  const { violations } = verifyNumericFormulationGuard({
    rawText, confirmedText: confirmedCaseText(working), opinion: data.opinion, detail: data.detail, revisedDetail: data.revisedDetail,
    adrRows: data.adrRows as never, suspectRows: data.suspectRows as never, concomRows: data.concomRows as never,
    knownDrugs: deriveKnownDrugs([...working.suspectRows, ...working.concomRows].map((row) => ({ drug: String(row.drug ?? '') }))),
  });
  const parsed = { ok: true, data: structuredClone(data), warnings: [], cleanReply: '' } as unknown as ParsedReview;
  const held = sanitizeNumericParsedReview(parsed, violations, working).data;
  const patient = held.patient ? { ...held.patient } as Record<string, unknown> : undefined;
  const checked = validatePatientNumericFields(patient, buildPatientMeasureGrounding(rawText, working.meta), rawText);
  return {
    data: dropUnsupportedScores({ ...held, patient: patient && Object.keys(patient).length > 0 ? patient as ParsedAdrUpdate['patient'] : undefined }),
    warnings: [...violations.map((item) => item.message), ...checked.warnings],
  };
}
