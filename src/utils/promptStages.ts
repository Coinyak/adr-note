import type { LiteratureItem, PolicyMode, ReportConfig, WritingSettings } from '../types/adr';
import type { EmrSpan, EmrSpanAnnotation, EmrSpanEvidenceRef } from '../types/emrIndex';
import type { ComparisonCard, VerificationViolation } from '../domain/verification/types';
import { compileRules, buildEvaluationPromptBlock } from '../domain/governance/ruleCompiler';
import {
  CAUSALITY_CHECKLIST_RULE,
  CAUSALITY_SCALE_GUIDANCE_RULE,
} from '../domain/causalityScoring';
import { isLinkOnlyLiteratureItem } from './drugQuery';
import { DETAIL_H1_RULES } from './detailDistill';

export const FAST_PATH_MAX_CHARS = 8_000;
export const CHUNK_MAP_THRESHOLD = 12_000;
export const CHUNK_TARGET_CHARS = 12_000;

export interface EmrChunk {
  chunkId: string;
  index: number;
  charStart: number;
  charEnd: number;
  text: string;
}

/** 원문을 무손실로 12K자 이하 청크로 분할한다. concat(chunks.map(c=>c.text)) === rawText. */
export function splitEmrIntoChunks(rawText: string, targetChars = CHUNK_TARGET_CHARS): EmrChunk[] {
  if (!rawText) return [];
  const chunks: EmrChunk[] = [];
  let pos = 0;
  let index = 0;
  while (pos < rawText.length) {
    let end = Math.min(rawText.length, pos + targetChars);
    if (end < rawText.length) {
      const newline = rawText.lastIndexOf('\n', end - 1);
      if (newline > pos + Math.floor(targetChars * 0.5)) end = newline + 1;
      else {
        const period = Math.max(rawText.lastIndexOf('. ', end - 2), rawText.lastIndexOf('다. ', end - 2));
        if (period > pos + Math.floor(targetChars * 0.5) && period + 2 <= end) end = period + 2;
        else {
          const space = rawText.lastIndexOf(' ', end - 1);
          if (space > pos + Math.floor(targetChars * 0.5)) end = space + 1;
        }
      }
    }
    chunks.push({
      chunkId: `C${String(index + 1).padStart(3, '0')}`,
      index,
      charStart: pos,
      charEnd: end,
      text: rawText.slice(pos, end),
    });
    pos = end;
    index += 1;
  }
  return chunks;
}

export function choosePipelineMode(rawText: string): 'fast' | 'decomposed' {
  return rawText.length <= FAST_PATH_MAX_CHARS ? 'fast' : 'decomposed';
}

export function needsChunkMap(rawText: string): boolean {
  return rawText.length > CHUNK_MAP_THRESHOLD;
}

export function formatSpanBlock(
  spans: readonly EmrSpan[],
  annotations: readonly EmrSpanAnnotation[],
  maxCharsPerSpan = 900,
): string {
  const annotationBySpan = new Map(annotations.map((item) => [item.spanId, item]));
  return spans
    .map((span) => {
      const annotation = annotationBySpan.get(span.spanId);
      const tags = [
        annotation?.polarity !== 'affirmed' ? annotation?.polarity : '',
        annotation?.temporality && annotation.temporality !== 'current' ? annotation.temporality : '',
        annotation?.adminStatus && annotation.adminStatus !== 'unknown' ? annotation.adminStatus : '',
        ...(annotation?.riskSignals ?? []).map((signal) => `risk:${signal}`),
      ].filter(Boolean).join(' | ');
      const excerpt = span.rawExcerpt.length > maxCharsPerSpan
        ? `${span.rawExcerpt.slice(0, maxCharsPerSpan)}…`
        : span.rawExcerpt;
      return `[${span.spanId}]${tags ? ` (${tags})` : ''} ${excerpt}`;
    })
    .join('\n\n');
}

/** Pass 1 청크 Map: 원문을 버리지 않고 청크별 핵심 임상 단서와 스팬 후보만 요약한다. */
export function buildChunkMapPrompt(chunk: EmrChunk, totalChunks: number): string {
  return [
    '당신은 초장문 EMR의 청크 분류기다. 원문에 없는 내용을 만들지 말고 이 청크에서만 판단한다.',
    `청크 ${chunk.chunkId} (${chunk.index + 1}/${totalChunks}, offset ${chunk.charStart}-${chunk.charEnd})`,
    '- 다음 JSON만 반환: {"summary":"2문장 이내","activeFacts":["..."],"suspectedSignals":["..."],"evidenceSpans":[{"spanId":"S0001","quote":"..."}]}',
    '- 부정·과거력·예정 오더·MAR 미투약은 활성 이상반응/실제 투약 후보로 승격하지 말고 suspectedSignals에만 표시한다.',
    '- 청크 경계에서 잘린 문장은 앞뒤 청크와 이어질 수 있으므로 날짜·약물·부정어를 단정하지 말고 suspectedSignals에 남긴다.',
    '- 가명 토큰([PATIENT_n], [MASK_n] 등)은 그대로 유지한다.',
    '--- 청크 원문 ---',
    chunk.text,
  ].join('\n');
}

/** Step A: 순수 임상 추출·추론. 스타일·표현 지시 없이 원문 스팬 근거만 요구한다. */
export function buildStepAPrompt(params: {
  spans: readonly EmrSpan[];
  annotations: readonly EmrSpanAnnotation[];
  extractionScope?: 'core_adr_focused' | 'balanced' | 'comprehensive_raw';
  extractionScopeText?: string;
  chunkSummaries?: string[];
  pageIndexPaths?: string[];
  confirmedAnswers?: string;
  reviewInstruction?: string;
}): string {
  const scope = params.extractionScopeText?.trim() || params.extractionScope || 'balanced';
  return [
    '당신은 임상약물감시 추출기다. 원문과 태그만 근거로 자유롭게 임상 추론을 수행한다.',
    `추출 범위: ${scope}. 원문에 없는 사실·날짜·수치·용량·약물 역할을 창작하지 않는다.`,
    '[원문 스팬 — 대괄호는 스팬 ID]',
    formatSpanBlock(params.spans, params.annotations, Infinity),
    ...(params.chunkSummaries?.length
      ? ['[청크 Map 요약 — 참고용, 원문 스팬 대조 필수]', ...params.chunkSummaries.map((line) => `- ${line}`)]
      : []),
    ...(params.pageIndexPaths?.length
      ? ['[PageIndex 목차 경로]', ...params.pageIndexPaths.map((line) => `- ${line}`)]
      : []),
    params.confirmedAnswers ? `[사용자 확인 완료]\n${params.confirmedAnswers}` : '',
    params.reviewInstruction?.trim() ? `[사용자 리뷰 지시]\n${params.reviewInstruction.trim()}` : '',
    '[추론 원칙]',
    '- 진술·호소, 처방 오더, 실제 투약(시행 기록·MAR), 중단, 호전, 재투여, 대체원인을 약물·증상·회차별로 구분해 해석하고, 원문에서 확인한 사실과 추정·평가를 clinicalReasoning에서 분리한다.',
    '- 접수일·보고일을 발현일로 자동 입력하지 않는다. 같은 날 여러 경험, 동시·별시각 노출, 서로 다른 날의 같은 증상 재발(별개 회차), 재노출, 단순 중복·추가 정보를 날짜·시각·회차로 구분하고 접수일만으로 합치거나 나누지 않는다. 같은 약·증상이라도 새 날짜에 다시 발생하면 별도 행으로 유지한다. 두 약의 동시 노출만으로 상호작용이나 두 약 모두의 원인을 확정하지 않는다.',
    '- 과거 문단을 복사한 반복 기록은 독립 근거로 세지 않고 최신 한 줄 정정을 우선한다. 복사된 과거 중단·알레르기 문구가 최근 기록에 남아 있어도 새 회차로 보지 않으며, 반대로 새 날짜·투여·재발이 명시되면 별개 사건으로 본다. 뒤늦게 입력된 과거력도 현재 사건과 구분한다.',
    '- 상충하는 진술은 임의로 해결하지 말고 clinicalReasoning.limitations에 남긴다. 판단을 바꾸는 결정적 사실을 확인할 수 있을 때만 questions에 묻고(최대 2건), 해결할 수 없는 모순이나 근거 부족을 숨기지 않는다.',
    '- 약어·오타·한영 혼용·깨진 표·역순 기록은 원문 표기와 출처를 보존하고 근거 없이 약어를 확장하지 않는다.',
    '- 시간적 선후관계, 중단 후 호전, 재투여, 병용약·비약물 대체원인을 원문 문맥에서 독립적으로 판단한다. 같은 약·회차·증상의 기록만 연결한다.',
    '- negated(부정)·historical(과거력)·scheduled_future(예정)·not_administered(미투약) 스팬은 활성 이상반응·실제 투약으로 승격하지 않는다.',
    '- 의심약이나 이상반응이 여러 건이면 각 이상반응과 짝지어진 의심약을 pairEvals: [{"term":"","drug":""}]에 연결한다(필요한 약물-증상 조합은 빠뜨리지 말되 무관하거나 미확인인 조합은 생략하고 모든 조합에 같은 관련성을 복제하지 않는다).',
    '- 의심약·병용약·이상반응 표 행마다 evidenceSpans: [{"spanId":"S0001","quote":"원문 인용"}]을 반드시 붙인다. 인용은 대상 약물·증상·회차를 실제로 지지하는 원문 구절로 한정한다.',
    '- 환자 진술·관찰된 사실·처방/실제 투여·원보고자 평가·현 검토자의 최종 의견을 구분하고, 원보고자·초기 평가 등급과 근거 괄호는 보존한다. 강의·기존 보고서·다른 모델 의견은 참고자료이며 고정 답안이 아니다.',
    '- clinicalReasoning에 대체 원인(alternatives), 반증(counterEvidence), 남은 불확실성(limitations), 원보고자 평가(reporterAssessment), 판단 근거를 간결히 적는다. 병원 필수 항목과 보고자 문체는 제공된 설정·규칙을 따른다.',
    '- 불확실한 내용은 clinicalReasoning과 questions에 남기고 임의로 확정하지 않는다. 다만 EMR·처방·문헌에서 추론 가능한 사항과 평가자 주관 해석 차이는 questions로 묻지 말고, 원문에 객관적 사실이 완전히 빠져 안전성(SAE) 또는 인과성 등급이 결정적으로 달라질 때만 최대 2건으로 남긴다. 확인 가능하고 결론을 바꿀 사실만 한 번 묻고 이미 처리한 질문은 반복하지 않는다.',
    '반드시 아래 JSON 객체 하나만 반환한다:',
    '{"patient":{"name":"","regNo":"","sexAge":"","dept":"","dx":""},"adrRows":[{"term":"","startDate":"","endDate":"","outcome":"","sae":"","action":"","evidenceSpans":[{"spanId":"S0001","quote":""}]}],"suspectRows":[{"drug":"","dose":"","doseNote":"","freq":"","interval":"","startDate":"","endDate":"","indication":"","action":"","rechallenge":"","evidenceSpans":[{"spanId":"S0001","quote":""}]}],"concomRows":[{"drug":"","dose":"","doseNote":"","freq":"","interval":"","startDate":"","endDate":"","indication":"","action":"","note":"","evidenceSpans":[{"spanId":"S0001","quote":""}]}],"pairEvals":[{"term":"","drug":""}],"clinicalReasoning":{"onset":"","dechallenge":"","rechallenge":"","alternatives":"","counterEvidence":"","reporterAssessment":"","mar":"","limitations":""},"questions":[]}',
  ].filter(Boolean).join('\n\n');
}

export function buildStepBContext(params: {
  evidence?: readonly LiteratureItem[];
  ruleEval?: { who?: string; kor?: string; naranjo?: string; ctcae?: string; emrBox?: string; dataSufficiency?: string };
  whatIf?: ComparisonCard[];
}): string {
  const lines: string[] = ['[Step B — 공식 문헌·로컬 규칙 선조회 결과(LLM 호출 없음)]'];
  if (params.evidence?.length) {
    lines.push('[공식 문헌 근거]');
    for (const item of params.evidence) {
      if (isLinkOnlyLiteratureItem(item)) {
        lines.push(`- [${item.role}] ${item.drug}: 공식 페이지 링크만 연결됨(허가사항 본문 미추출 — 인용 문구를 추정하지 말 것)${item.url ? ` [${item.url}]` : ''}`);
      } else {
        lines.push(`- [${item.role}] ${item.drug} (${item.sourceLabel}): ${item.quote}${item.url ? ` [${item.url}]` : ''}`);
      }
    }
  } else {
    lines.push('- 선조회된 공식 문헌 근거 없음. PMID/DOI/라벨 문구를 창작하지 않는다.');
  }
  if (params.ruleEval) {
    lines.push('[공식 규칙 엔진 독립 계산]');
    lines.push(`- WHO-UMC: ${params.ruleEval.who ?? '미평가'} · 한국형: ${params.ruleEval.kor ?? '미평가'} · Naranjo: ${params.ruleEval.naranjo ?? '미평가'} · CTCAE: ${params.ruleEval.ctcae ?? '미평가'}`);
    if (params.ruleEval.dataSufficiency) lines.push(`- 자료 충분도: ${params.ruleEval.dataSufficiency}`);
  }
  if (params.whatIf?.length) {
    lines.push('[민감도(What-If) 후보]');
    for (const card of params.whatIf) {
      lines.push(`- LLM ${card.llmGrade} vs 규칙 ${card.ruleGrade} · 미충족: ${card.missingCriteria.join(', ') || '없음'}`);
    }
  }
  return lines.join('\n');
}

/** Step C: 검증 완료 표·공식 문헌·RuleCompiler 출력으로 검토의견만 합성한다. 원문 전체 재전송 금지. */
export function buildStepCPrompt(params: {
  rows: { adrRows?: unknown[]; suspectRows?: unknown[]; concomRows?: unknown[] };
  pairEvals?: readonly { term?: string; drug?: string }[];
  officialContext: string;
  reportConfig: ReportConfig;
  writingSettings?: WritingSettings;
  caseRules?: readonly string[];
  policy?: PolicyMode;
  comparisonCards?: string;
  repullContext?: string;
  clinicalReasoning?: Record<string, unknown>;
  opinionPartsOverride?: string;
  reviewInstruction?: string;
  detailDistill?: boolean;
}): string {
  const compiled = compileRules({
    reportConfig: params.reportConfig,
    caseRules: params.caseRules,
    policy: params.policy,
    writingSettings: params.writingSettings,
  });
  const skipOpinionParts = Boolean(
    compiled.slots.find((slot) => slot.slot === 'opinionSections')?.overridden
    || params.opinionPartsOverride,
  );
  return [
    '당신은 ADR 보고서 검토의견 합성기다. 아래 검증된 자료만으로 검토의견을 작성한다.',
    `[검증된 표]\n${JSON.stringify(params.rows)}`,
    params.pairEvals?.length
      ? `[Step A 쌍 연결]\n${params.pairEvals.map((pair) => `- ${String(pair.term ?? '').trim()} ↔ ${String(pair.drug ?? '').trim()}`).join('\n')}`
      : '',
    params.officialContext,
    params.comparisonCards ? `[LLM 추론 vs 공식 규칙 비교 카드 — 불일치를 숨기지 말고 한계로 서술]\n${params.comparisonCards}` : '',
    params.repullContext ? `[온디맨드 원문 재조회]\n${params.repullContext}` : '',
    params.clinicalReasoning && Object.keys(params.clinicalReasoning).length > 0
      ? `[Step A 임상 추론 — 원문 근거 확인용, 표·공식 규칙과 충돌하면 한계로 명시]\n${JSON.stringify(params.clinicalReasoning)}`
      : '',
    compiled.promptBlock,
    buildEvaluationPromptBlock(params.reportConfig, { skipOpinionParts }),
    params.opinionPartsOverride ? `[검토의견 구성 사용자 지정]\n${params.opinionPartsOverride}` : '',
    params.reviewInstruction?.trim() ? `[사용자 리뷰 지시]\n${params.reviewInstruction.trim()}` : '',
    params.detailDistill ? DETAIL_H1_RULES : '',
    '[작성 규칙]',
    '- 원문 전체를 다시 받지 않고 제공된 검증 표·공식 문헌·스팬 근거만 사용한다.',
    '- 표와 어긋나는 등급·중대성·결과를 쓰지 않는다. 규칙 엔진과 견해가 다르면 차이와 미충족 기준을 명시한다.',
    '- 검토의견은 근거 있는 핵심만 짧게 쓰고, 복사·반복 문단을 별도 근거로 세지 않으며 관찰 사실과 평가·한계를 구분한다.',
    '- 환자 진술·관찰된 사실·원보고자 평가·현 검토자의 최종 의견을 구분한다. 원보고자·초기 평가 등급과 근거 괄호는 보존하고 최종 의견과 다르면 차이를 함께 서술한다.',
    '- 결론을 지지하는 근거와 반증, 대체 원인, 남은 불확실성과 판단 이유를 간결히 적는다. 강의·실제 보고서·다른 모델 의견은 참고자료일 뿐 고정 답안으로 삼지 않는다.',
    '- 병원 필수 항목과 보고자 문체(보고서 설정·사용자 규칙·문체 설정)를 따르고, 확인 가능하고 결론을 바꿀 사실만 한 번 묻는다.',
    '- 부정·과거력·예정·미투약을 활성 사실로 서술하지 않는다.',
    '- 검토의견 본문에는 (S0001), [S0001] 같은 내부 원문 스팬 ID를 절대 적지 않는다.',
    '- 규칙 엔진의 계산을 그대로 베끼지 말고 검증 표와 공식 문헌에 근거해 WHO-UMC 등급을 독립적으로 판단해 causality.who에 적는다.',
    '- 한국형 v2.0 4번은 병용약물 단독 설명 불가 또는 상호작용(+2)/병용약 단독 설명(-3)/정보 부족(0), Naranjo Q5는 단독 대체원인 없음(+2)/단독 유발 가능 상대약·질환(-1)/불명확(0)으로 구분한다. 한국형 총점이 12점 이상이어도 재투여 양성 등 결정적 근거가 없으면 WHO-UMC는 Probable을 유지한다.',
    CAUSALITY_CHECKLIST_RULE,
    CAUSALITY_SCALE_GUIDANCE_RULE,
    '- [Step A 쌍 연결]과 검증된 표의 모든 (이상반응, 의심약) 쌍마다 causality.pairs[]를 빠짐없이 작성한다. 쌍 연결이 비어 있으면 표의 이상반응과 의심약 관계를 근거로 연결한다.',
    `반환 형식: {"opinion":"검토의견",${params.detailDistill ? '"detail":"H.1 6요소로 정리한 상세내용",' : ''}"causality":{"who":"WHO-UMC 등급(예: Possible (가능함))","pairs":[{"term":"이상반응","drug":"의심약","who":"WHO-UMC 등급","korItems":[{"label":"1. 시간적 선후관계","state":"ok|no|na","score":3,"note":"한 줄 근거"}],"naranjoItems":[{"label":"1. 기존 보고 여부","state":"ok|no|na","score":1,"note":"한 줄 근거"}]}]}}`,
  ].filter(Boolean).join('\n\n');
}

export function buildStepCComparisonContext(violations: readonly VerificationViolation[], cards: readonly ComparisonCard[]): string {
  const lineV = violations.map((item) => `- [${item.code}] ${item.message}`);
  const lineC = cards.map((card) => `- LLM(${card.llmGrade}) vs 규칙(${card.ruleGrade}): ${card.missingCriteria.join(', ') || '미충족 기준 없음'}`);
  return [...lineV, ...lineC].join('\n');
}

export function buildStepAContextRows(row: { adrRows?: unknown[]; suspectRows?: unknown[]; concomRows?: unknown[] }): string {
  return JSON.stringify(row);
}

/** 각 행에 evidenceSpans가 없으면 스팬 인용 누락으로 표시한다. */
export function collectRowEvidenceRefs(row: { evidenceSpans?: EmrSpanEvidenceRef[] }): EmrSpanEvidenceRef[] {
  return Array.isArray(row.evidenceSpans) ? row.evidenceSpans : [];
}
