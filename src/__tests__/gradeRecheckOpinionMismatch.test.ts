import { describe, expect, test, vi } from 'vitest';
import { runReview, type ModelRequest } from '../../evals/seriousness/harness';
import { createBlankCase } from '../data/seedCases';
import { KOR_CHECKLIST_LABELS, NARANJO_CHECKLIST_LABELS } from '../domain/causalityScoring';
import { extractWhoMentions, findAutoReplaceableWhoMention } from '../domain/opinionGradeContext';

const extractAutoReplaceableWhoGrade = (sentence: string) => findAutoReplaceableWhoMention(sentence)?.key ?? null;
import { choosePipelineMode, FAST_PATH_MAX_CHARS } from '../utils/promptStages';
import { recheckGrades, type RecheckPair } from '../workspace/ai/gradeRecheck';
import { applyOpinionSentencesWithReport, namesOldGrade } from '../workspace/ai/gradeRecheckOpinion';

const items = (labels: readonly string[], scores: Record<number, number>) =>
  labels.map((label, i) => ({
    label,
    state: (scores[i + 1] ?? 0) > 0 ? ('ok' as const) : ('na' as const),
    score: scores[i + 1] ?? 0,
    note: '합성 근거',
  }));

const makePair = (drug: string, term: string, who = 'Probable'): RecheckPair => ({
  drug,
  term,
  who,
  korItems: items(KOR_CHECKLIST_LABELS, { 1: 3, 2: 0 }),
  naranjoItems: items(NARANJO_CHECKLIST_LABELS, { 2: 2, 3: 0 }),
});

const rows = (drugs: string[], terms: string[]) => ({
  adrRows: terms.map((term) => ({ term, startDate: '', endDate: '', outcome: '알 수 없음', sae: '', action: '' })) as never,
  suspectRows: drugs.map((drug) => ({ drug, startDate: '', endDate: '', action: '투여중지', rechallenge: '' })) as never,
  concomRows: [] as never,
});

describe('WHO-UMC 등급 언급 인식 일반화', () => {
  test.each([
    'WHO-UMC 기준에 따라 인과성은 상당히 확실함(Probable)으로 판단된다.',
    '두드러기는 WHO-UMC 기준 상당히 확실함(Probable), 한국형 6점으로 평가하였다.',
    '이를 근거로 WHO-UMC 프로토콜에 따라 Probable 인과성으로 분류하였다.',
    'WHO-UMC 분류에서 Probable 수준의 인과성을 부여한다.',
  ])('한국어·영문 결합 표기(%s)에서 Probable을 인식한다', (text) => {
    const keys = extractWhoMentions(text).map((m) => m.grade);
    expect(keys).toContain('Probable');
  });

  test('다른 척도(Naranjo/한국형)에 귀속된 등급은 오인하지 않는다', () => {
    const text = 'WHO-UMC Possible이며 Naranjo 6점으로 Probable이다.';
    const keys = extractWhoMentions(text).map((m) => m.grade);
    expect(keys).toEqual(['Possible']);
  });
});

describe('등급 변경 뒤 의견 불일치 처리·경고', () => {
  const base = {
    source: '합성약 P 10mg 투여 후 발진 발생. 중단 후 경과 미상.',
    rows: rows(['합성약 P'], ['발진']),
    evaluator: createBlankCase(),
  };

  test('한글+괄호 영문 표기도 의견 수리를 호출하고 수정한다', async () => {
    const opinion = '합성약 P 투여 후 발진이 발생했다. WHO-UMC 기준에 따라 인과성은 상당히 확실함(Probable)으로 판단된다.';
    const ask = vi.fn(async (_prompt: string, kind?: string) => (
      kind === 'opinion'
        ? JSON.stringify({
            sentences: [{
              before: 'WHO-UMC 기준에 따라 인과성은 상당히 확실함(Probable)으로 판단된다.',
              after: 'WHO-UMC 기준에 따라 인과성은 가능함(Possible)으로 판단된다.',
            }],
          })
        : '{"check":"중단 후 경과 미상","who":"Possible"}'
    ));
    const out = await recheckGrades({ ...base, opinion, pairs: [makePair('합성약 P', '발진')], ask });
    expect(ask).toHaveBeenCalledTimes(2);
    expect(out.pairs[0].who).toBe('Possible');
    expect(out.opinion).toContain('가능함(Possible)');
    expect(out.opinionWarnings ?? []).toEqual([]);
  });

  test('이유 문장 제안 및 자유서술 결합 문장은 안전 규칙으로 거절되고 사용자 확인 경고를 남긴다', async () => {
    const opinion = '타원인 가능성이 낮다. 중단 후 경과가 없어 인과성을 Probable로 판단한다.';
    const ask = vi.fn(async (_prompt: string, kind?: string) => (
      kind === 'opinion'
        ? JSON.stringify({
            sentences: [
              { before: '타원인 가능성이 낮다.', after: '타원인 가능성을 배제할 수 없다.' },
              { before: '중단 후 경과가 없어 인과성을 Probable로 판단한다.', after: '중단 후 경과가 없어 인과성을 Possible로 판단한다.' },
            ],
          })
        : '{"check":"대체원인 미배제","who":"Possible"}'
    ));
    const out = await recheckGrades({ ...base, opinion, pairs: [makePair('합성약 P', '발진')], ask });
    expect(out.opinion).toBe(opinion);
    expect((out.opinionWarnings ?? []).length).toBeGreaterThan(0);
    expect(out.opinionWarnings!.join(' ')).toContain('합성약 P — 발진');
  });

  test('수리 요청 실패 시 원 의견을 보존하고 불일치 확인 경고를 남긴다', async () => {
    const opinion = '합성약 P 발진은 WHO-UMC 프로토콜에 따라 Probable 인과성으로 분류하였다.';
    const ask = vi.fn(async (_prompt: string, kind?: string) => (
      kind === 'opinion' ? null : '{"check":"중단 후 경과 미상","who":"Possible"}'
    ));
    const out = await recheckGrades({ ...base, opinion, pairs: [makePair('합성약 P', '발진')], ask });
    expect(out.opinion).toBe(opinion);
    expect((out.opinionWarnings ?? []).length).toBeGreaterThan(0);
  });

  test('AI가 비운 의견은 대신 쓰지 않고 수리도 요청하지 않는다', async () => {
    const ask = vi.fn(async () => '{"check":"미상","who":"Possible"}');
    const out = await recheckGrades({ ...base, opinion: '   ', pairs: [makePair('합성약 P', '발진')], ask });
    expect(out.opinion).toBe('   ');
    expect(ask).toHaveBeenCalledTimes(1);
    expect(out.opinionWarnings ?? []).toEqual([]);
  });

  test('AI 응답이 비어 있으면 기존 직접 편집 의견(customOpinionEdited)을 보존하고 경고만 남긴다', async () => {
    const opinion = '합성약 P 발진은 WHO-UMC Probable로 직접 작성함.';
    const ask = vi.fn(async () => '{"check":"미상","who":"Possible"}');
    const out = await recheckGrades({
      ...base,
      opinion: '   ',
      evaluator: { ...createBlankCase(), opinion, customOpinionEdited: true },
      pairs: [makePair('합성약 P', '발진')],
      ask,
    });
    expect(ask).toHaveBeenCalledTimes(1);
    expect(out.opinion).toBe('   ');
    expect(out.opinionEvents?.map((e) => e.kind)).toEqual(['kept_existing_opinion_on_grade_change']);
    expect((out.opinionWarnings ?? []).length).toBeGreaterThan(0);
  });

  test('한국어 단독 WHO 언급도 탐지하되 일반 서술은 오인하지 않는다', () => {
    expect(extractWhoMentions('WHO-UMC 기준상 상당히 확실함으로 판단한다.').map((m) => m.grade)).toContain('상당히 확실함');
    expect(extractWhoMentions('WHO-UMC 기준을 참고하였으며 추적 관찰이 가능함.')).toEqual([]);
    expect(extractAutoReplaceableWhoGrade('WHO-UMC 기준상 상당히 확실함으로 판단한다.')).toBe('Probable');
    // 0.1.46 허용목록 통합: 비앵커 단독 표기는 수동 동기화와 동일하게 자동 치환하지 않는다.
    expect(extractAutoReplaceableWhoGrade('Probable로 본다.')).toBeNull();
    expect(extractAutoReplaceableWhoGrade('WHO-UMC "Probable"로 평가한다.')).toBe('Probable');
    expect(extractAutoReplaceableWhoGrade('기존 메모에는 "Probable로 평가함"이라고 적혀 있다.')).toBeNull();
    expect(extractAutoReplaceableWhoGrade('추후 중단 후 호전되면 Probable로 상향 가능하다.')).toBeNull();
    expect(extractAutoReplaceableWhoGrade('WHO-UMC Probable로 평가되나 추가 확인이 필요하다.')).toBeNull();
    expect(namesOldGrade('기존 메모에는 "Probable로 평가함"이라고 적혀 있다.', [{ drug: '합성약 P', term: '발진', from: 'Probable', to: 'Possible' }])).toBe(true);
    expect(namesOldGrade('추후 중단 후 호전되면 Probable로 상향 가능하다.', [{ drug: '합성약 P', term: '발진', from: 'Probable', to: 'Possible' }])).toBe(true);
  });

  test('가정문·인용문·다른 쌍·비앵커 문장은 자동 치환하지 않고 명시적 WHO-UMC 쌍 헤더만 허용한다', () => {
    const text = [
      '기존 메모에는 "Probable로 평가함"이라고 적혀 있다.',
      '추후 중단 후 호전되면 Probable로 상향 가능하다.',
      '합성약 Q에 의한 설사는 WHO-UMC Probable로 평가한다.',
      '합성약 P에 의한 발진은 WHO-UMC Probable로 평가한다.',
    ].join(' ');
    const report = applyOpinionSentencesWithReport(
      text,
      [
        { before: '기존 메모에는 "Probable로 평가함"이라고 적혀 있다.', after: '기존 메모에는 "Possible로 평가함"이라고 적혀 있다.' },
        { before: '추후 중단 후 호전되면 Probable로 상향 가능하다.', after: '추후 중단 후 호전되면 Possible로 상향 가능하다.' },
        { before: '합성약 Q에 의한 설사는 WHO-UMC Probable로 평가한다.', after: '합성약 Q에 의한 설사는 WHO-UMC Possible로 평가한다.' },
        { before: '합성약 P에 의한 발진은 WHO-UMC Probable로 평가한다.', after: '합성약 P에 의한 발진은 WHO-UMC Possible로 평가한다.' },
      ],
      {
        changed: [{ drug: '합성약 P', term: '발진', from: 'Probable', to: 'Possible' }],
        pairs: [{ drug: '합성약 P', term: '발진' }, { drug: '합성약 Q', term: '설사' }],
      },
    );
    expect(report.appliedCount).toBe(1);
    expect(report.rejectedCount).toBe(3);
    expect(report.opinion).toContain('"Probable로 평가함"');
    expect(report.opinion).toContain('호전되면 Probable로 상향 가능하다.');
    expect(report.opinion).toContain('합성약 Q에 의한 설사는 WHO-UMC Probable로 평가한다.');
    expect(report.opinion).toContain('합성약 P에 의한 발진은 WHO-UMC Possible로 평가한다.');
  });

  test('부분 문자열(문장 조각) before 제안은 인용문·가정문 경계를 우회하지 못하고 거절된다', async () => {
    // 단 1회만 등장해도(기존 text.split(before).length === 2 우회 조건) 문장 경계가 다르면 거절한다.
    const cases = [
      '기존 메모에는 "Probable로 평가한다."라고 적혀 있다.',
      '만약 재투여 시 재발하면 Probable로 평가한다.',
    ];
    for (const text of cases) {
      const report = applyOpinionSentencesWithReport(
        text,
        [{ before: 'Probable로 평가한다.', after: 'Possible로 평가한다.' }],
        {
          changed: [{ drug: '합성약 P', term: '발진', from: 'Probable', to: 'Possible' }],
          pairs: [{ drug: '합성약 P', term: '발진' }],
        },
      );
      expect(report.appliedCount).toBe(0);
      expect(report.rejectedCount).toBe(1);
      expect(report.opinion).toBe(text);
    }

    const text = cases[0];
    const out = await recheckGrades({
      ...base,
      opinion: text,
      pairs: [makePair('합성약 P', '발진')],
      ask: async (_prompt, kind) => (
        kind === 'opinion'
          ? JSON.stringify({ sentences: [{ before: 'Probable로 평가한다.', after: 'Possible로 평가한다.' }] })
          : '{"check":"중단 후 경과 미상","who":"Possible"}'
      ),
    });
    expect(out.opinion).toBe(text);
    expect((out.opinionWarnings ?? []).length).toBeGreaterThan(0);
  });
});

describe('customOpinionEdited 재리뷰 회귀 방지 (단문·장문 전체 경로)', () => {
  const shortSource = '2026-01-05 합성약 A 10mg 투여 후 2026-01-07 설사 발생.';
  const padSourceToLength = (targetLength: number) => {
    const tail = `\n\n${shortSource}`;
    const line = '2025-01-01 외래 정기 방문. 특이 호소 없음.\n\n';
    const needed = targetLength - tail.length;
    const repeat = Math.ceil(needed / line.length);
    const head = line.repeat(repeat).slice(0, needed);
    return `${head}${tail}`;
  };
  const shortBoundarySource = padSourceToLength(FAST_PATH_MAX_CHARS);
  const longBoundarySource = padSourceToLength(FAST_PATH_MAX_CHARS + 1);
  const oldOpinion = '합성약 A 설사는 WHO-UMC Probable로 판단함.';
  const fixedOpinion = '합성약 A 설사는 WHO-UMC Possible로 판단함.';
  const recheckPair = {
    term: '설사',
    drug: '합성약 A',
    who: 'Probable (상당히 확실함)',
    sae: '비중대',
    korItems: items(KOR_CHECKLIST_LABELS, { 1: 3, 4: 2, 5: 1 }),
    naranjoItems: items(NARANJO_CHECKLIST_LABELS, { 2: 2 }),
  };
  const aiReply = (opinion = oldOpinion) => JSON.stringify({
    adrRows: [{ term: '설사', startDate: '2026-01-07', endDate: '', outcome: '', sae: '비중대', action: '' }],
    suspectRows: [{ drug: '합성약 A', startDate: '2026-01-05', action: '투여중지' }],
    concomRows: [],
    opinion,
    causality: { who: recheckPair.who, pairs: [recheckPair] },
  });
  const makeCase = (raw: string, existingOpinion = '이전에 저장된 의견') => ({
    ...createBlankCase(),
    id: 're_review_custom_edited',
    isBlank: false,
    detail: raw,
    rawEmr: raw,
    opinion: existingOpinion,
    customOpinionEdited: true,
  });

  test('정확한 8,000자(단문 fast) 경계에서 customOpinionEdited=true여도 새 AI 의견을 수리한다', async () => {
    expect(shortBoundarySource.length).toBe(8_000);
    expect(choosePipelineMode(shortBoundarySource)).toBe('fast');
    const seen: ModelRequest[] = [];
    const result = await runReview(makeCase(shortBoundarySource), async (request) => {
      seen.push(request);
      if (request.userPrompt.includes('앞에서 같은 기록을 평가한 답')) return '{"check":"중단 후 경과 미상","who":"Possible"}';
      if (request.userPrompt.includes('바뀌었다. 다시 평가한 근거')) return JSON.stringify({ sentences: [{ before: oldOpinion, after: fixedOpinion }] });
      return `\`\`\`adr-update\n${aiReply()}\n\`\`\``;
    });
    expect(seen.some((req) => req.userPrompt.includes('"timeline"'))).toBe(false);
    expect(seen.some((req) => req.userPrompt.includes('당신은 임상약물감시 추출기다'))).toBe(false);
    expect(seen.some((req) => req.userPrompt.includes('바뀌었다. 다시 평가한 근거'))).toBe(true);
    expect(result!.final.evalSummary.who).toBe('Possible');
    expect(result!.final.opinion).toContain('Possible');
    expect(result!.final.opinion).not.toContain('Probable');
    expect(result!.final.evalSummary.pairEvals?.[0]).toMatchObject({ who: 'Possible', aiFirstWho: 'Probable' });
    expect(result!.warnings.some((w) => w.includes('직접 편집한 검토의견을 유지했으니'))).toBe(false);
  });

  test('정확한 8,001자(장문 decomposed) 경계에서 단일 폴백 없이 map·extract·opinion·recheck·opinionFix를 통과한다', async () => {
    expect(longBoundarySource.length).toBe(8_001);
    expect(choosePipelineMode(longBoundarySource)).toBe('decomposed');
    const seen: ModelRequest[] = [];
    const result = await runReview(makeCase(longBoundarySource), async (request) => {
      seen.push(request);
      const prompt = request.userPrompt;
      if (prompt.includes('"timeline"')) {
        return JSON.stringify({ timeline: [{ time: '2026-01-07', event: '설사', quote: '설사 발생' }] });
      }
      if (prompt.includes('당신은 임상약물감시 추출기다')) {
        const spanMatch = prompt.match(/\[(S\d{4})\][^\n]*합성약 A 10mg/);
        const spanId = spanMatch?.[1] ?? 'S0001';
        return JSON.stringify({
          patient: { name: '', regNo: '', sexAge: '', dept: '', dx: '' },
          adrRows: [{ term: '설사', startDate: '2026-01-07', endDate: '', outcome: '', sae: '비중대', action: '', evidenceSpans: [{ spanId, quote: '설사 발생' }] }],
          suspectRows: [{ drug: '합성약 A', startDate: '2026-01-05', action: '투여중지', evidenceSpans: [{ spanId, quote: '합성약 A 10mg' }] }],
          concomRows: [],
          pairEvals: [{ term: '설사', drug: '합성약 A' }],
          meddraTerms: [],
          questions: [],
        });
      }
      if (prompt.includes('당신은 ADR 보고서 검토의견 합성기다')) {
        return JSON.stringify({ pairs: [recheckPair], who: recheckPair.who, opinion: oldOpinion });
      }
      if (prompt.includes('앞에서 같은 기록을 평가한 답')) return '{"check":"중단 후 경과 미상","who":"Possible"}';
      if (prompt.includes('바뀌었다. 다시 평가한 근거')) return JSON.stringify({ sentences: [{ before: oldOpinion, after: fixedOpinion }] });
      throw new Error(`예상치 못한 단일 폴백 또는 미확인 프롬프트: ${prompt.slice(0, 120)}`);
    });
    expect(seen.some((req) => req.userPrompt.includes('"timeline"'))).toBe(true);
    expect(seen.some((req) => req.userPrompt.includes('당신은 임상약물감시 추출기다'))).toBe(true);
    expect(seen.some((req) => req.userPrompt.includes('당신은 ADR 보고서 검토의견 합성기다'))).toBe(true);
    expect(seen.some((req) => req.userPrompt.includes('앞에서 같은 기록을 평가한 답'))).toBe(true);
    expect(seen.some((req) => req.userPrompt.includes('바뀌었다. 다시 평가한 근거'))).toBe(true);
    expect(result!.final.evalSummary.who).toBe('Possible');
    expect(result!.final.opinion).toContain('Possible');
    expect(result!.final.opinion).not.toContain('Probable');
    expect(result!.final.evalSummary.pairEvals?.[0]).toMatchObject({ who: 'Possible', aiFirstWho: 'Probable' });
    expect(result!.warnings.some((w) => w.includes('직접 편집한 검토의견을 유지했으니'))).toBe(false);
  });

  test('새 AI 의견이 비어 있고 출처가 불확실하면 중립적으로 기존 검토의견 유지 경고를 남긴다', async () => {
    const existing = '이전에 저장된 검토의견(WHO-UMC Probable 기준).';
    const result = await recheckGrades({
      source: shortSource,
      pairs: [makePair('합성약 A', '설사')],
      who: 'Probable',
      opinion: '',
      rows: rows(['합성약 A'], ['설사']),
      evaluator: { ...createBlankCase(), opinion: existing, customOpinionEdited: true },
      ask: async () => '{"check":"중단 후 경과 미상","who":"Possible"}',
    });
    expect(result.opinion).toBe('');
    expect(result.pairs[0].who).toBe('Possible');
    expect((result.opinionWarnings ?? []).join(' ')).toContain('기존 검토의견');
    expect((result.opinionWarnings ?? []).join(' ')).not.toContain('직접 편집한 검토의견');
    expect((result.opinionWarnings ?? []).join(' ')).toContain('Probable → Possible');
  });
});

describe('수정 후(after) 문장 안전 검증 반례 9종', () => {
  const scope = {
    changed: [{ drug: '합성약 A', term: '발진', from: 'Probable', to: 'Possible' }],
    pairs: [{ drug: '합성약 A', term: '발진' }, { drug: '합성약 B', term: '설사' }],
  };
  const singleScope = {
    changed: [{ drug: '합성약 A', term: '발진', from: 'Probable', to: 'Possible' }],
    pairs: [{ drug: '합성약 A', term: '발진' }],
  };

  test('1. 정상적인 구조적 WHO Probable → Possible 결론 변경은 허용하고 자유서술 접두는 보존한다', () => {
    const before = '합성약 A 발진은 WHO-UMC Probable로 평가한다.';
    const after = '합성약 A 발진은 WHO-UMC Possible로 평가한다.';
    const report = applyOpinionSentencesWithReport(before, [{ before, after }], singleScope);
    expect(report.appliedCount).toBe(1);
    expect(report.opinion).toBe(after);

    const proseBefore = '합성약 A 10mg에 의한 발진은 WHO-UMC Probable로 평가한다.';
    const proseAfter = '합성약 A 10mg에 의한 발진은 WHO-UMC Possible로 평가한다.';
    const proseReport = applyOpinionSentencesWithReport(proseBefore, [{ before: proseBefore, after: proseAfter }], singleScope);
    expect(proseReport.appliedCount).toBe(0);
    expect(proseReport.opinion).toBe(proseBefore);
  });

  test.each([
    ['2. 부정문 전환', 'WHO-UMC Possible이 아니다.'],
    ['2b. 부정 평가 전환', 'WHO-UMC Possible로 평가할 수 없다.'],
    ['3. 가정문 전환(만약)', '만약 중단 후 호전되면 WHO-UMC Possible로 평가한다.'],
    ['3b. 가정문 전환(호전되면)', '추후 호전되면 WHO-UMC Possible로 상향 가능하다.'],
    ['4. 인용문 전환', '기존 메모에는 "WHO-UMC Possible로 평가함"이라고 적혀 있다.'],
    ['5. 이전+새 등급 잔존(에서)', '합성약 A 10mg에 의한 발진은 Probable에서 Possible로 평가한다.'],
    ['5b. 이전+새 등급 잔존(보다는)', '합성약 A 10mg에 의한 발진은 Probable보다는 Possible로 본다.'],
    ['6. WHO+Naranjo 혼재', '합성약 A 10mg에 의한 발진은 WHO-UMC Possible 및 Naranjo Probable로 평가한다.'],
    ['7. 다른 약물·이상반응 혼입', '합성약 A 10mg 발진과 합성약 B 설사는 WHO-UMC Possible로 평가한다.'],
    ['8a. 약명 변경(A→B)', '합성약 B 10mg에 의한 발진은 WHO-UMC Possible로 평가한다.'],
    ['8b. 용량·단위 변경(10mg→10g)', '합성약 A 10g에 의한 발진은 WHO-UMC Possible로 평가한다.'],
    ['8c. 날짜 추가', '2026-01-05 합성약 A 10mg에 의한 발진은 WHO-UMC Possible로 평가한다.'],
    ['9. 새 임상 사실 절 생성', '합성약 A 10mg에 의한 발진은 재투여 시 재발하였고 발열도 동반되어 WHO-UMC Possible로 평가한다.'],
  ])('%s은(는) 자동 치환을 차단하고 원문을 보존한다', (_label, after) => {
    const before = '합성약 A 10mg에 의한 발진은 WHO-UMC Probable로 평가한다.';
    const report = applyOpinionSentencesWithReport(before, [{ before, after }], scope);
    expect(report.appliedCount).toBe(0);
    expect(report.rejectedCount).toBe(1);
    expect(report.opinion).toBe(before);
  });
});

describe('A1 본문 동일성 기반 자동 수정 경계 반례(합성 12종)', () => {
  const single = (from = 'Probable', to = 'Possible') => ({
    changed: [{ drug: '합성약 A', term: '발진', from, to }],
    pairs: [{ drug: '합성약 A', term: '발진' }],
  });

  test.each([
    ['영문 단독 등급 변경', '합성약 A 발진은 WHO-UMC Probable로 평가한다.', '합성약 A 발진은 WHO-UMC Possible로 평가한다.', 'Probable', 'Possible'],
    ['조사 전환(으로→로)', '합성약 A 발진은 WHO-UMC Certain으로 평가한다.', '합성약 A 발진은 WHO-UMC Possible로 평가한다.', 'Certain', 'Possible'],
    ['조사 전환(로→으로)', '합성약 A 발진은 WHO-UMC Probable로 평가한다.', '합성약 A 발진은 WHO-UMC Conditional으로 평가한다.', 'Probable', 'Conditional'],
    ['영문+한글 병기', 'WHO-UMC 기준상 Probable (상당히 확실함)으로 평가한다.', 'WHO-UMC 기준상 Possible (가능함)로 평가한다.', 'Probable', 'Possible'],
    ['한글+영문 병기', 'WHO-UMC 기준상 상당히 확실함(Probable)으로 판단한다.', 'WHO-UMC 기준상 가능함(Possible)으로 판단한다.', 'Probable', 'Possible'],
    ['WHO 앵커 한글 단독', 'WHO-UMC 기준상 상당히 확실함으로 판단한다.', 'WHO-UMC 기준상 가능함으로 판단한다.', 'Probable', 'Possible'],
    ['독립 다중 척도(WHO 분리)', 'WHO-UMC Probable, 한국형 v2.0 3점 (Possible), Naranjo 1점 (Possible)로 평가한다.', 'WHO-UMC Possible, 한국형 v2.0 3점 (Possible), Naranjo 1점 (Possible)로 평가한다.', 'Probable', 'Possible'],
    ['선행 타 척도 별도 등급 후 WHO', 'Naranjo 5점(Probable)이며 WHO-UMC Probable로 평가한다.', 'Naranjo 5점(Probable)이며 WHO-UMC Possible로 평가한다.', 'Probable', 'Possible'],
  ])('정상 등급 전용 변경 허용: %s', (_label, before, after, from, to) => {
    const report = applyOpinionSentencesWithReport(before, [{ before, after }], single(from, to));
    expect(report.appliedCount).toBe(1);
    expect(report.opinion).toBe(after);
  });

  test.each([
    ['비등급 괄호 포함 WHO 표기', 'WHO-UMC Probable (중단 미기록)로 평가한다.', 'WHO-UMC Possible (중단 미기록)로 평가한다.', 'Probable', 'Possible'],
    ['비표준 인용 다중 척도', "WHO-UMC 기준에서 'Probable', 한국형 v2.0에서 '가능 (점수 3)', Naranjo에서는 '가능 (점수 1)'로 평가한다.", "WHO-UMC 기준에서 'Possible', 한국형 v2.0에서 '가능 (점수 3)', Naranjo에서는 '가능 (점수 1)'로 평가한다.", 'Probable', 'Possible'],
    ['쉼표 뒤 자유서술(과거 평가)', 'WHO-UMC Probable, 이는 과거 평가이다.', 'WHO-UMC Possible, 이는 과거 평가이다.', 'Probable', 'Possible'],
    ['쉼표 뒤 자유서술(판단 보류)', 'WHO-UMC Probable, 현재는 판단 보류.', 'WHO-UMC Possible, 현재는 판단 보류.', 'Probable', 'Possible'],
    ['출처 괄호 결합', 'WHO-UMC Probable (타원 평가)', 'WHO-UMC Possible (타원 평가)', 'Probable', 'Possible'],
    ['중단 후 호전 → 중단 전 호전', '중단 후 호전되어 Probable로 평가한다.', '중단 전 호전되어 Possible로 평가한다.', 'Probable', 'Possible'],
    ['호전 → 악화', '중단 후 호전되어 Probable로 평가한다.', '중단 후 악화되어 Possible로 평가한다.', 'Probable', 'Possible'],
    ['투여 → 미투여', '합성약 A 투여 후 발진이 발생하여 Probable로 평가한다.', '합성약 A 미투여 후 발진이 발생하여 Possible로 평가한다.', 'Probable', 'Possible'],
    ['재투여 후 재발 → 재투여 후 호전', '재투여 후 재발하여 Probable로 평가한다.', '재투여 후 호전되어 Possible로 평가한다.', 'Probable', 'Possible'],
    ['재발 → 무재발', '재투여 후 재발로 Probable로 평가한다.', '재투여 후 무재발로 Possible로 평가한다.', 'Probable', 'Possible'],
    ['임상 사실 추가', '중단 후 호전되어 Probable로 평가한다.', '중단 후 호전되고 발열이 없어 Possible로 평가한다.', 'Probable', 'Possible'],
    ['임상 사실 삭제', '중단 후 호전되어 Probable로 평가한다.', '호전되어 Possible로 평가한다.', 'Probable', 'Possible'],
    ['임상 설명 괄호 삭제', 'WHO-UMC Probable (중단 미기록)로 평가한다.', 'WHO-UMC Possible로 평가한다.', 'Probable', 'Possible'],
    ['날짜 변경', '2026-01-05 투여 후 Probable로 평가한다.', '2026-01-06 투여 후 Possible로 평가한다.', 'Probable', 'Possible'],
    ['수치·용량 변경', '합성약 A 10mg 투여 후 Probable로 평가한다.', '합성약 A 20mg 투여 후 Possible로 평가한다.', 'Probable', 'Possible'],
    ['약명 변경', '합성약 A 투여 후 Probable로 평가한다.', '합성약 B 투여 후 Possible로 평가한다.', 'Probable', 'Possible'],
    ['WHO+Naranjo 공유 등급', 'WHO-UMC 및 Naranjo 기준에 따라 인과성은 Probable로 판단된다.', 'WHO-UMC 및 Naranjo 기준에 따라 인과성은 Conditional로 판단된다.', 'Probable', 'Conditional'],
    ['WHO+한국형 공유 등급', 'WHO-UMC와 한국형 기준에서 Probable로 판단된다.', 'WHO-UMC와 한국형 기준에서 Possible로 판단된다.', 'Probable', 'Possible'],
    ['Naranjo+WHO 공유 등급', 'Naranjo 및 WHO-UMC 기준에 따라 Probable로 판단된다.', 'Naranjo 및 WHO-UMC 기준에 따라 Possible로 판단된다.', 'Probable', 'Possible'],
    ['영문+한글 병기 불일치', 'WHO-UMC Probable (가능함)로 평가한다.', 'WHO-UMC Possible (가능함)로 평가한다.', 'Probable', 'Possible'],
    ['한글+영문 병기 불일치', 'WHO-UMC 가능함(Probable)으로 판단한다.', 'WHO-UMC 가능함(Possible)으로 판단한다.', 'Probable', 'Possible'],
  ])('위험·모호한 변경 차단: %s', (_label, before, after, from, to) => {
    const report = applyOpinionSentencesWithReport(before, [{ before, after }], single(from, to));
    expect(report.appliedCount).toBe(0);
    expect(report.rejectedCount).toBe(1);
    expect(report.opinion).toBe(before);
  });

  test('다중 약물·다중 이상반응에서는 다른 약물의 등급 문장이나 미귀속 문장을 수정하지 않는다', () => {
    const text = '합성약 A 발진은 WHO-UMC Probable로 평가한다. 합성약 B 설사는 WHO-UMC Probable로 평가한다. 종합적으로 WHO-UMC Probable로 평가한다.';
    const report = applyOpinionSentencesWithReport(
      text,
      [
        { before: '합성약 A 발진은 WHO-UMC Probable로 평가한다.', after: '합성약 A 발진은 WHO-UMC Possible로 평가한다.' },
        { before: '합성약 B 설사는 WHO-UMC Probable로 평가한다.', after: '합성약 B 설사는 WHO-UMC Possible로 평가한다.' },
        { before: '종합적으로 WHO-UMC Probable로 평가한다.', after: '종합적으로 WHO-UMC Possible로 평가한다.' },
      ],
      {
        changed: [{ drug: '합성약 A', term: '발진', from: 'Probable', to: 'Possible' }],
        pairs: [{ drug: '합성약 A', term: '발진' }, { drug: '합성약 B', term: '설사' }],
      },
    );
    expect(report.appliedCount).toBe(1);
    expect(report.rejectedCount).toBe(2);
    expect(report.opinion).toContain('합성약 A 발진은 WHO-UMC Possible로 평가한다.');
    expect(report.opinion).toContain('합성약 B 설사는 WHO-UMC Probable로 평가한다.');
    expect(report.opinion).toContain('종합적으로 WHO-UMC Probable로 평가한다.');
  });

  test('앞선 콜론 헤더에 매달린 들여쓰기 문장은 AI opinionFix도 거절하고 원문을 보존한다', () => {
    const text = '타원 기록:\n  WHO-UMC Probable로 평가했다.';
    const report = applyOpinionSentencesWithReport(
      text,
      [{ before: 'WHO-UMC Probable로 평가했다.', after: 'WHO-UMC Possible로 평가했다.' }],
      single('Probable', 'Possible'),
    );
    expect(report.appliedCount).toBe(0);
    expect(report.rejectedCount).toBe(1);
    expect(report.opinion).toBe(text);
  });

  test.each([
    ['위첨자 10⁹/L → 109/L', 'ANC 1.2×10⁹/L 감소로 WHO-UMC Probable로 판단한다.', 'ANC 1.2×109/L 감소로 WHO-UMC Possible로 판단한다.'],
    ['위첨자 10² → 102', '배양 10² CFU/mL 소견으로 WHO-UMC Probable로 판단한다.', '배양 102 CFU/mL 소견으로 WHO-UMC Possible로 판단한다.'],
    ['아래첨자 CO₂ → CO2', 'CO₂ 저류 소견으로 WHO-UMC Probable로 판단한다.', 'CO2 저류 소견으로 WHO-UMC Possible로 판단한다.'],
    ['단위 기호 50 ㎎ → 50 mg', '합성약 A 50 ㎎ 투여 후 WHO-UMC Probable로 판단한다.', '합성약 A 50 mg 투여 후 WHO-UMC Possible로 판단한다.'],
    ['온도 기호 38.5℃ → 38.5°C', '발열 38.5℃ 확인되어 WHO-UMC Probable로 판단한다.', '발열 38.5°C 확인되어 WHO-UMC Possible로 판단한다.'],
    ['전각 괄호 → 반각', '합성약 A（50mg）투여 후 WHO-UMC Probable로 판단한다.', '합성약 A(50mg)투여 후 WHO-UMC Possible로 판단한다.'],
    ['원문자 ① → 1', '① 발열 후 WHO-UMC Probable로 판단한다.', '1 발열 후 WHO-UMC Possible로 판단한다.'],
    ['NBSP → 일반 공백', '합성약\u00a0A 투여 후 WHO-UMC Probable로 판단한다.', '합성약 A 투여 후 WHO-UMC Possible로 판단한다.'],
  ])('NFKC 원문 변형 차단: %s', (_label, before, after) => {
    const report = applyOpinionSentencesWithReport(before, [{ before, after }], single('Probable', 'Possible'));
    expect(report.appliedCount).toBe(0);
    expect(report.rejectedCount).toBe(1);
    expect(report.opinion).toBe(before);
  });

  test('원문의 특수 기호(10⁹/L·38.5℃·CO₂·㎎·NBSP)가 임상 메모 괄호 안에 유지된 등급 변경은 허용하고 바이트 단위로 보존한다', () => {
    const before = 'WHO-UMC Probable (상당히 확실함)으로 판단한다. 합성약\u00a0A 50 ㎎ 투여 후 ANC 1.2×10⁹/L, CO₂ 저류, 38.5℃ 발열이 확인되었다.';
    const after = 'WHO-UMC Possible (가능함)로 판단한다. 합성약\u00a0A 50 ㎎ 투여 후 ANC 1.2×10⁹/L, CO₂ 저류, 38.5℃ 발열이 확인되었다.';
    const report = applyOpinionSentencesWithReport(
      before,
      [{ before: 'WHO-UMC Probable (상당히 확실함)으로 판단한다.', after: 'WHO-UMC Possible (가능함)로 판단한다.' }],
      single('Probable', 'Possible'),
    );
    expect(report.appliedCount).toBe(1);
    expect(report.rejectedCount).toBe(0);
    expect(report.opinion).toBe(after);
    expect(report.opinion).toContain('10⁹/L');
    expect(report.opinion).toContain('38.5℃');
    expect(report.opinion).toContain('CO₂');
    expect(report.opinion).toContain('50 ㎎');
    expect(report.opinion).toContain('합성약\u00a0A');
  });
});

describe('Part C. 다중 척도 귀속·점수 형식 불일치 감지 (독립 합성 사례)', () => {
  test('다중 척도 독립 병기에서 WHO 수정은 안전 적용되고 점수 없는 한국형 불일치는 별도 경고로 감지된다', async () => {
    const { reconcileOpinionCausality } = await import('../domain/evalChecklistOpinion');
    const before = '평가 결과 WHO-UMC는 Probable, 한국형 3.0은 Unlikely, Naranjo는 Possible로 분류되었다.';
    const after = '평가 결과 WHO-UMC는 Conditional, 한국형 3.0은 Unlikely, Naranjo는 Possible로 분류되었다.';
    const report = applyOpinionSentencesWithReport(before, [{ before, after }], {
      changed: [{ drug: '가상약 라임', term: '두드러기', from: 'Probable', to: 'Conditional' }],
      pairs: [{ drug: '가상약 라임', term: '두드러기' }],
    });
    expect(report.appliedCount).toBe(1);
    expect(report.opinion).toBe(after);

    const rec = reconcileOpinionCausality(report.opinion, {
      ...createBlankCase().evalSummary,
      who: 'Conditional',
      kor: '3점 (Possible)',
      naranjo: '4점 (Possible)',
      pairEvals: [],
    });
    // 한국형 3.0은 Unlikely를 WHO-UMC로 오인하지 않아야 한다.
    expect(extractWhoMentions(report.opinion).map((m) => m.grade)).toEqual(['Conditional']);
    expect(rec.conflicts.some((c) => c.field === 'who')).toBe(false);
    expect(rec.conflicts.some((c) => c.field === 'kor' && /Unlikely/i.test(c.found))).toBe(true);
    expect(rec.warnings.some((w) => w.includes('한국형') && w.includes('Unlikely'))).toBe(true);
  });

  test('점 단위 없는 Naranjo 점수 표기 형식을 WHO-UMC로 오인하지 않고 점수 불일치를 경고한다', async () => {
    const { reconcileOpinionCausality } = await import('../domain/evalChecklistOpinion');
    const before = 'WHO-UMC 평가에서 투여 경과를 바탕으로 Probable 등급을 부여하며, Naranjo 점수 3(Possible)으로 정리한다.';
    const after = 'WHO-UMC 평가에서 투여 경과를 바탕으로 Possible 등급을 부여하며, Naranjo 점수 3(Possible)으로 정리한다.';
    // Naranjo 점수 3(Possible)이 WHO-UMC 언급으로 새어 나오면 안 된다.
    expect(extractWhoMentions(before).map((m) => m.grade)).toEqual(['Probable']);
    expect(extractWhoMentions(after).map((m) => m.grade)).toEqual(['Possible']);

    // 비허용 서술 꼬리('등급을 부여하며')는 보수적으로 거절되어 원문과 확인 안내를 유지한다.
    const report = applyOpinionSentencesWithReport(before, [{ before, after }], {
      changed: [{ drug: '가상약 민트', term: '어지럼', from: 'Probable', to: 'Possible' }],
      pairs: [{ drug: '가상약 민트', term: '어지럼' }],
    });
    expect(report.appliedCount).toBe(0);
    expect(report.rejectedCount).toBe(1);
    expect(report.opinion).toBe(before);

    // 최종 표의 Naranjo 6점 (Probable)과 의견의 Naranjo 점수 3(Possible) 불일치를 감지한다.
    const rec = reconcileOpinionCausality(after, {
      ...createBlankCase().evalSummary,
      who: 'Possible',
      kor: '9점 (Probable)',
      naranjo: '6점 (Probable)',
      pairEvals: [],
    });
    expect(rec.conflicts.some((c) => c.field === 'naranjo' && c.found.includes('3점'))).toBe(true);
    expect(rec.warnings.some((w) => w.includes('Naranjo') && w.includes('3점'))).toBe(true);
  });

  test('서로 다른 척도가 다른 등급을 가지는 것 자체는 일치하는 표와 의견이면 오류로 보지 않는다', async () => {
    const { reconcileOpinionCausality } = await import('../domain/evalChecklistOpinion');
    const opinion = 'WHO-UMC 기준으로 Possible, 한국형 v2.0 9점 (Probable), Naranjo 점수 5(Probable)로 평가하였다.';
    const rec = reconcileOpinionCausality(opinion, {
      ...createBlankCase().evalSummary,
      who: 'Possible',
      kor: '9점 (Probable)',
      naranjo: '5점 (Probable)',
      pairEvals: [],
    });
    expect(rec.conflicts).toEqual([]);
    expect(rec.warnings).toEqual([]);
  });
});
