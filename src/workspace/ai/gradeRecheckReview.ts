/** 단문 리뷰 답에 등급 다시 묻기를 적용한다. 검증보다 먼저 불러야 검증이 최종 등급을 본다. */
import type { AdrCase } from '../../types/adr';
import { keepTableValues } from '../../domain/verification/previousRows';
import { recheckGrades, type GradeAsk } from './gradeRecheck';
import type { ParsedReview, ParsedReviewWithNumericHold } from './reviewReplySpans';
import type { ReviewAiCallOptions } from './reviewAiCall';

export async function recheckSingleReview(
  opts: Pick<ReviewAiCallOptions, 'working'>,
  /** 첫 요청에 보낸, 제외한 문단을 뺀 사본. */
  sent: AdrCase,
  parsed: ParsedReview,
  ask: GradeAsk | undefined,
): Promise<ParsedReview> {
  const causality = parsed.data.causality;
  if (!causality?.pairs?.length) return parsed;
  const { working } = opts;
  const rows = keepTableValues({
    adrRows: parsed.data.adrRows,
    suspectRows: parsed.data.suspectRows,
    concomRows: parsed.data.concomRows,
  }, { adrRows: working.adrRows, suspectRows: working.suspectRows, concomRows: working.concomRows });
  const opinion = parsed.data.opinion ?? '';
  const result = await recheckGrades({
    source: sent.rawEmr.trim() ? sent.rawEmr : sent.detail,
    pairs: causality.pairs,
    who: causality.who,
    opinion,
    opinionOrigin: 'ai',
    rows: {
      adrRows: (rows.adrRows ?? working.adrRows) as AdrCase['adrRows'],
      suspectRows: (rows.suspectRows ?? working.suspectRows) as AdrCase['suspectRows'],
      concomRows: (rows.concomRows ?? working.concomRows) as AdrCase['concomRows'],
    },
    evaluator: working,
    ask,
  });
  const next: ParsedReviewWithNumericHold = {
    ...parsed,
    ...(result.opinionWarnings?.length ? { warnings: [...parsed.warnings, ...result.opinionWarnings] } : {}),
    ...(result.opinionEvents?.length ? { recheckEvents: result.opinionEvents } : {}),
    data: {
      ...parsed.data,
      ...(result.opinion !== opinion ? { opinion: result.opinion } : {}),
      causality: { ...causality, pairs: result.pairs, ...(result.who ? { who: result.who } : {}) },
    },
  };
  return next;
}
