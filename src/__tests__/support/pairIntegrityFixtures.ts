import { expect } from 'vitest';
import { createBlankCase, DEFAULT_REPORT_CONFIG } from '../../data/seedCases';
import { KOR_CHECKLIST_LABELS, NARANJO_CHECKLIST_LABELS } from '../../domain/causalityScoring';
import { indexEmrLocal } from '../../domain/emrIndex';
import type { AdrCase, CausalityChecklistItem, PairEval } from '../../types/adr';
import { DEFAULT_WRITING_SETTINGS } from '../../utils/a4Writing';
import { DEFAULT_REVIEW_REQUEST } from '../../utils/clearedCells';
import { needsDetailDistill } from '../../utils/detailDistill';
import { FAST_PATH_MAX_CHARS } from '../../utils/promptStages';
import { runLongEmrPipeline } from '../../workspace/ai/longEmrPipeline';
import { pairKey } from '../../workspace/pairEvaluation';

export const BASE = '가상제제 모래';
export const DRUG_8 = `${BASE} 8mg`;
export const DRUG_8_SPACED = `${BASE} 8 mg`;
export const DRUG_4 = `${BASE} 4mg`;
export const DRUG_80 = `${BASE} 80mg`;
export const DRUG_C = '가상병용 바위 10mg';
export const TERM_RASH = '발진';
export const TERM_ITCH = '가려움';
export const MARKER_8 = '합성 근거 8mg';
export const MARKER_4 = '합성 근거 4mg';
export const MARKER_80 = '합성 근거 80mg';
export const LOCK_MEMO = '수동 메모\n둘째 줄 | 보존';
export const POSSIBLE = 'Possible (가능함)';
export const PROBABLE = 'Probable (상당히 확실함)';
export const UNLIKELY = 'Unlikely (가능성 적음)';

export const EVENTS = [
  { time: '2026-02-03', event: `${DRUG_8} 사용 시작`, quote: `2026-02-03 ${DRUG_8} 사용 시작.` },
  { time: '2026-02-04', event: `${TERM_RASH} 발생`, quote: `2026-02-04 ${TERM_RASH} 발생.` },
  { time: '2026-02-05', event: `${DRUG_8} 중단, 이후 경과 미기록`, quote: `2026-02-05 ${DRUG_8} 중단, 이후 경과 미기록.` },
  { time: '2026-02-06', event: `${DRUG_4} 사용 시작`, quote: `2026-02-06 ${DRUG_4} 사용 시작.` },
];

export function makeLongSource(extra = ''): string {
  const base = `${EVENTS.map((e) => e.quote).join('\n')}\n${extra}`;
  return `${base.padEnd(FAST_PATH_MAX_CHARS, '참고 기록. ')}끝`;
}

export function makeWorking(source = makeLongSource()): AdrCase {
  return {
    ...createBlankCase(),
    id: 'pair_attr_synth',
    title: '합성 함량 귀속 검증',
    isBlank: false,
    detail: source,
    originalDetail: source,
    rawEmr: source,
  };
}

export function makeChecklist(
  labels: readonly string[],
  slot: number,
  score: number,
  note: string,
  extra?: Partial<CausalityChecklistItem>,
): CausalityChecklistItem[] {
  return labels.map((label, i) => (
    i + 1 === slot
      ? { label, state: score > 0 ? 'ok' : score < 0 ? 'no' : 'na', score, note, ...extra }
      : { label, state: 'na', score: 0, note: '미확인' }
  ));
}

export function suspectRow(drug: string, over: Partial<AdrCase['suspectRows'][number]> = {}): AdrCase['suspectRows'][number] {
  return {
    drug,
    kpicQuery: '',
    dose: '1',
    doseNote: '',
    freq: '1',
    interval: '1',
    startDate: '2026-02-03',
    endDate: '',
    indication: '',
    meddraCode: '',
    action: '투여중지',
    rechallenge: '모름',
    lot: '',
    ...over,
  };
}

export function adrRow(term: string, over: Partial<AdrCase['adrRows'][number]> = {}): AdrCase['adrRows'][number] {
  return {
    term,
    meddra: '',
    startDate: '2026-02-04',
    endDate: '',
    timeNote: '',
    outcome: '',
    sae: '비중대',
    action: '',
    ...over,
  };
}

export function parseKaersSection68(text: string): { headerLine: string; pairLines: string[]; opinion: string } {
  const splitIdx = text.indexOf('\n\n');
  const top = splitIdx >= 0 ? text.slice(0, splitIdx) : text;
  const opinion = splitIdx >= 0 ? text.slice(splitIdx + 2) : '';
  const lines = top.split('\n');
  return {
    headerLine: lines[0] ?? '',
    pairLines: lines.slice(1).filter((line) => line.startsWith('- ')),
    opinion,
  };
}

export function assertKaersDrugPairConsistency(
  text: string,
  expectedDrug: string,
  term: string,
  forbiddenDrug?: string,
): void {
  const { pairLines, opinion } = parseKaersSection68(text);
  const matchingLines = pairLines.filter((line) => line.includes(`— ${term}:`) && line.startsWith(`- ${expectedDrug} — `));
  expect(matchingLines, `pairLines missing ${expectedDrug} — ${term}: ${JSON.stringify(pairLines)}`).toHaveLength(1);
  expect(opinion, `opinion missing ${expectedDrug}`).toContain(expectedDrug);
  if (forbiddenDrug) {
    const wrongLines = pairLines.filter((line) => line.includes(`— ${term}:`) && line.startsWith(`- ${forbiddenDrug} — `));
    const expectedWho = matchingLines[0]?.match(/WHO-UMC\s+([A-Za-z]+)/)?.[1];
    const wrongSharesExpectedGrade = Boolean(expectedWho && wrongLines.some((line) => line.includes(`WHO-UMC ${expectedWho}`)));
    if (wrongSharesExpectedGrade && !opinion.includes(forbiddenDrug)) {
      expect.fail(`KAERS pair/opinion drug mismatch: row ${forbiddenDrug} carries ${expectedWho} while opinion names ${expectedDrug}`);
    }
  }
}

export async function runPipelineScenario(opts: {
  source?: string;
  tableDrugs: string[];
  linkDrugs: string[];
  cDrug?: string;
  cMarker?: string;
  cWho?: string;
  cPairs?: Array<{
    drug: string;
    term: string;
    who: string;
    korItems?: CausalityChecklistItem[];
    naranjoItems?: CausalityChecklistItem[];
  }>;
  evaluator?: AdrCase;
  extraOpinion?: string;
}) {
  const source = opts.source ?? makeLongSource();
  const working = makeWorking(source);
  const doc = indexEmrLocal(working.rawEmr, working.id);
  const evidence = (idx: number) => {
    const quote = EVENTS[idx].quote;
    const span = doc.spans.find((s) => s.rawExcerpt.includes(quote))!;
    return [{ spanId: span.spanId, quote }];
  };
  const cDrug = opts.cDrug ?? DRUG_8;
  const cMarker = opts.cMarker ?? MARKER_8;
  const cWho = opts.cWho ?? PROBABLE;
  const opinionText = opts.extraOpinion ?? `${cDrug}의 ${TERM_RASH}은 WHO-UMC ${cWho}로 판단한다.`;
  const cPairs = opts.cPairs ?? [{
    drug: cDrug,
    term: TERM_RASH,
    who: cWho,
    korItems: makeChecklist(KOR_CHECKLIST_LABELS, 1, 3, cMarker),
    naranjoItems: makeChecklist(NARANJO_CHECKLIST_LABELS, 2, 2, cMarker),
  }];
  const fixture: Record<string, unknown> = {
    map: { timeline: EVENTS },
    extract: {
      adrRows: [{ term: TERM_RASH, startDate: EVENTS[1].time, evidenceSpans: evidence(1) }],
      drugRows: opts.tableDrugs.map((drug) => ({
        drug,
        role: 'suspect',
        startDate: drug === DRUG_4 ? EVENTS[3].time : EVENTS[0].time,
        action: drug === DRUG_4 ? '용량변경없음' : '투여중지',
        evidenceSpans: evidence(drug === DRUG_4 ? 3 : 0),
      })),
      pairEvals: opts.linkDrugs.map((drug) => ({ drug, term: TERM_RASH })),
      questions: [],
    },
    opinion: {
      who: cWho,
      opinion: opinionText,
      pairs: cPairs,
    },
    recheck: opts.tableDrugs.length > 1
      ? { pairs: [{ drug: cDrug, reaction: TERM_RASH, check: '중단 후 경과 미상', who: 'Possible' }] }
      : { check: '중단 후 경과 미상', who: 'Possible' },
    opinionFix: { sentences: [{ before: opinionText, after: opinionText.replace('Probable', 'Possible').replace('상당히 확실함', '가능함') }] },
  };
  const output = await runLongEmrPipeline({
    caseId: working.id,
    rawEmr: working.rawEmr,
    doc: structuredClone(doc),
    evaluator: structuredClone(opts.evaluator ?? working),
    reportConfig: DEFAULT_REPORT_CONFIG,
    writingSettings: DEFAULT_WRITING_SETTINGS,
    policy: 'clinical',
    reviewInstruction: DEFAULT_REVIEW_REQUEST,
    detailDistill: needsDetailDistill(working),
    skipLiterature: true,
    callAi: async (_prompt, { stage }) => JSON.stringify(fixture[stage] ?? {}),
  });
  return { working, doc, output };
}

export function makePriorWith8mgLock(baseCase: AdrCase, tableDrugs: string[] = [DRUG_8, DRUG_4]): AdrCase {
  return {
    ...structuredClone(baseCase),
    suspectRows: tableDrugs.map((drug) => suspectRow(drug, {
      startDate: drug === DRUG_4 ? '2026-02-06' : '2026-02-03',
      action: drug === DRUG_4 ? '용량변경없음' : '투여중지',
    })),
    adrRows: [adrRow(TERM_RASH)],
    evalSummary: {
      ...baseCase.evalSummary,
      pairEvals: [{
        id: 'previous_8mg',
        drug: DRUG_8,
        term: TERM_RASH,
        who: POSSIBLE,
        kor: '미평가',
        naranjo: '미평가',
        ctcae: '미평가',
        sae: '비중대',
        outcome: '',
        source: 'ai',
        aiWho: POSSIBLE,
        korItems: [{ label: KOR_CHECKLIST_LABELS[0], state: 'ok', score: 3, locked: true, note: LOCK_MEMO }],
      }],
    },
  };
}

export function has8mgLock(pair: PairEval | undefined): boolean {
  return Boolean(pair?.korItems?.some((item) => item.locked && item.score === 3 && item.note === LOCK_MEMO));
}

export function hasMarker(pair: PairEval | undefined, marker: string): boolean {
  return Boolean(pair?.naranjoItems?.some((item) => item.note === marker) || pair?.korItems?.some((item) => item.note === marker));
}

export function countByKey(pairs: readonly PairEval[], drug: string, term = TERM_RASH): number {
  return pairs.filter((pair) => pairKey(pair.term, pair.drug) === pairKey(term, drug)).length;
}
