// inspect-prompts.mjs가 Vite로 불러온다. 실제 환자·저장소·모델 연결 없이 제품 함수의 경계를 따라간다.
import assert from 'node:assert/strict';
import { createBlankCase, DEFAULT_REPORT_CONFIG as reportConfig } from '../src/data/seedCases';
import { DEFAULT_WRITING_SETTINGS as writingSettings } from '../src/utils/a4Writing';
import { DEFAULT_REVIEW_REQUEST as request } from '../src/utils/clearedCells';
import { buildReportSystemPrompt } from '../src/utils/chatPrompt';
import { choosePipelineMode, FAST_PATH_MAX_CHARS } from '../src/utils/promptStages';
import { needsDetailDistill } from '../src/utils/detailDistill';
import { indexEmrLocal } from '../src/domain/emrIndex';
import { KOR_CHECKLIST_LABELS, NARANJO_CHECKLIST_LABELS } from '../src/domain/causalityScoring';
import { isOffTablePair } from '../src/domain/gradeStatus';
import { buildSingleReviewPrompt } from '../src/workspace/ai/singleReviewPrompt';
import { runLongEmrPipeline } from '../src/workspace/ai/longEmrPipeline';
import { buildParsedReview } from '../src/workspace/ai/reviewReplySpans';
import { applyReviewCausalityGuardrails } from '../src/workspace/ai/reviewCausalityGuard';
import { applyParsedReview } from '../src/workspace/reviewResult';
import { applyCaseCausalityFromFacts } from '../src/workspace/caseCausality';
import { parseSavedCases } from '../src/workspace/workspaceBootstrap';
import { buildKaersReportText } from '../src/workspace/kaersReportText';

const options = {
  reportConfig, writingSettings, policy: 'clinical', history: '', caseRules: [],
  confirmedAnswers: [], evidence: [], pathBCases: [], userRefs: [], providerStatuses: [],
  llmConfig: { provider: 'ollamaLocal', model: 'synthetic', reasoningEffort: 'medium' },
};
const base = '가상제제 모래';
const target = base + ' 8mg';
const other = base + ' 4mg';
const term = '발진';
const marker = '합성 근거 8mg';
const memo = '수동 메모\n둘째 줄 | 보존';
const events = [
  ['2026-02-03', target + ' 사용 시작'],
  ['2026-02-04', term + ' 발생'],
  ['2026-02-05', target + ' 중단, 이후 경과 미기록'],
  ['2026-02-06', other + ' 사용 시작'],
].map(([time, event]) => ({ time, event, quote: time + ' ' + event + '.' }));
const content = events.map(e => e.quote).join('\n') + '\n';
const makeCase = (text) => ({
  ...createBlankCase(), id: 'demo', title: '공개 합성 예시', isBlank: false,
  detail: text, originalDetail: text, rawEmr: text,
});
const promptSource = content.padEnd(FAST_PATH_MAX_CHARS, '참고 기록. ');
const working = makeCase(promptSource + '끝');
const doc = indexEmrLocal(working.rawEmr, working.id);

function evidence(which) {
  const quote = events[which].quote;
  const span = doc.spans.find(s => s.rawExcerpt.includes(quote));
  return [{ spanId: span.spanId, quote }];
}

// 경로와 귀속을 식별하기 위한 고정 응답. 임상 정답이나 사용자 설정이 아니다.
function checklist(labels, slot, value) {
  return labels.map((label, i) => i + 1 === slot
    ? { label, state: 'ok', score: value, note: marker }
    : { label, state: 'na', score: 0, note: '미확인' });
}

function answers(link, drugs) {
  const who = 'Probable (상당히 확실함)';
  const opinion = target + '의 발진은 WHO-UMC Probable로 판단한다.';
  const check = { check: '중단 후 경과 미상', who: 'Possible' };
  return {
    map: { timeline: events },
    extract: {
      adrRows: [{ term, startDate: events[1].time, evidenceSpans: evidence(1) }],
      drugRows: drugs.map(drug => ({
        drug, role: 'suspect', startDate: events[drug === target ? 0 : 3].time,
        action: drug === target ? '투여중지' : '용량변경없음', evidenceSpans: evidence(drug === target ? 0 : 3),
      })),
      pairEvals: [{ drug: link, term }], questions: [],
    },
    opinion: { who, opinion, pairs: [{
      drug: target, term, who,
      korItems: checklist(KOR_CHECKLIST_LABELS, 1, 3),
      naranjoItems: checklist(NARANJO_CHECKLIST_LABELS, 2, 2),
    }] },
    recheck: drugs.length > 1 ? { pairs: [{ drug: target, reaction: term, ...check }] } : check,
    opinionFix: { sentences: [{ before: opinion, after: opinion.replace('Probable', 'Possible') }] },
  };
}

async function replay(link, drugs) {
  const prompts = {};
  const fixture = answers(link, drugs);
  const output = await runLongEmrPipeline({
    caseId: working.id, rawEmr: working.rawEmr, doc: structuredClone(doc), evaluator: structuredClone(working),
    reportConfig, writingSettings, policy: options.policy, reviewInstruction: request,
    detailDistill: needsDetailDistill(working), skipLiterature: true,
    callAi: async (prompt, { stage }) => {
      assert.ok(Object.hasOwn(fixture, stage) && !Object.hasOwn(prompts, stage), '모의 응답 경로를 확인하세요. ' + stage);
      prompts[stage] = prompt;
      return JSON.stringify(fixture[stage]);
    },
  });
  assert.ok(output.rows && !output.opinionMissing && prompts.opinion, '표 또는 의견이 생성되지 않음');
  return { prompts, output };
}

function snapshot(c) {
  return {
    pairs: c.evalSummary.pairEvals.map(p => ({
      약: p.drug, 증상: p.term, 표밖: isOffTablePair(p), 출처: p.source, WHO: p.who,
      근거: p.naranjoItems?.find(it => it.note === marker)?.note,
      잠금: p.korItems?.filter(it => it.locked).map(it => [it.label, it.score, it.note]) ?? [],
    })),
    복사문: buildKaersReportText(c, reportConfig).sections.find(s => s.title.includes('6~8')).text,
  };
}

function apply(working, output) {
  const parsed = buildParsedReview(output);
  assert.ok(parsed?.ok);
  const result = applyParsedReview({
    working, parsed, sourceDetail: working.detail, sourceRawEmr: working.rawEmr, reportProgress() {},
  });
  return { parsed, result };
}

async function makePriorCase() {
  const { output } = await replay(target, [target, other]);
  const { result } = apply(structuredClone(working), output);
  const previous = structuredClone(working);
  previous.suspectRows = result.working.suspectRows;
  previous.adrRows = result.working.adrRows;
  previous.evalSummary.pairEvals = [{
    id: 'previous', drug: target, term, who: 'Possible (가능함)', source: 'ai',
    korItems: [{ label: KOR_CHECKLIST_LABELS[0], state: 'ok', score: 3, locked: true, note: memo }],
  }];
  return previous;
}

async function trace(previous, link, drugs) {
  const { output } = await replay(link, drugs);
  const { parsed, result } = apply(structuredClone(previous), output);
  const applied = snapshot(result.working).pairs;
  const beforeRules = result.working.evalSummary.pairEvals;
  const calculated = await applyCaseCausalityFromFacts(result.working, options.policy, reportConfig, undefined, {
    recomputePairs: !result.hasNewAiPairs, newAiReview: true, aiCaseWho: result.aiCaseWho,
  });
  const warnings = new Set(result.guardrailWarnings);
  const final = applyReviewCausalityGuardrails(calculated, beforeRules, warnings, { aiCaseWho: result.aiCaseWho }).working;
  const before = snapshot(final);
  const [loaded] = parseSavedCases([JSON.stringify(final)], reportConfig);
  const after = snapshot(loaded);
  const linked = after.pairs.filter(p => p.근거 === marker);
  const onTarget = p => p.약 === target && p.증상 === term;
  return {
    표: output.rows.suspectRows.map(d => d.drug), A: output.rows.pairEvals.map(p => p.drug),
    C: output.aiPairs.map(p => p.drug), 병합: parsed.data.causality.pairs.map(p => p.drug),
    적용직후: applied, 반영단계안내: [...warnings], ...after,
    확인: {
      표내연결: after.pairs.some(p => onTarget(p) && !p.표밖),
      대상쌍유일: after.pairs.filter(onTarget).length === 1,
      대상에만근거연결: linked.length === 1 && onTarget(linked[0]),
      잠금메모유지: after.pairs.some(p => onTarget(p) && p.잠금.some(([label, score, note]) =>
        label === KOR_CHECKLIST_LABELS[0] && note === memo && score === 3)),
      재열기동일: JSON.stringify(before) === JSON.stringify(after),
    },
  };
}

export async function inspect(choice) {
  if (choice === 'pairs') {
    const previous = await makePriorCase();
    const cases = {
      명시: [target, [target, other]], 명시역순: [target, [other, target]],
      축약: [base, [target, other]], 역순: [base, [other, target]],
      함량충돌: [base, [other]], 함량충돌명시: [target, [other]],
    };
    const observed = {};
    for (const [key, args] of Object.entries(cases)) observed[key] = await trace(previous, ...args);
    return JSON.stringify(observed, null, 2);
  }
  const short = makeCase(content);
  const chat = (scope, readOnly = false) => buildReportSystemPrompt({ ...options, scope, readOnly, curCase: short });
  const { prompts } = await replay(target, [target, other]);
  const blocks = {
    single: buildSingleReviewPrompt(options, short),
    ...prompts, write: chat('write'), edit: chat('edit'), readOnly: chat('write', true),
  };
  if (choice) {
    assert.ok(Object.hasOwn(blocks, choice), '예시에서 이 단계에 도달하지 않음');
    return blocks[choice];
  }
  return [
    '합성 입력 · 모의 응답 · 외부 전송 0회 · 전송 직전의 마스킹과 공급자별 추가 지시 제외',
    '경로 경계 ' + promptSource.length + '자 ' + choosePipelineMode(promptSource)
      + ' / ' + working.rawEmr.length + '자 ' + choosePipelineMode(working.rawEmr),
    '단문·채팅은 시스템 지시문, 장문·재확인은 사용자 메시지 길이 (글자 수)',
    ...Object.entries(blocks).map(([key, text]) => key.padEnd(13) + text.length),
    '원문 예시  npm run inspect:prompts -- opinion',
    '함량·문항·잠금·JSON 재열기·KAERS 문자열  npm run inspect:prompts -- pairs',
  ].join('\n');
}
