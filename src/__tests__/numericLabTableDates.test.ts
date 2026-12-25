import { describe, expect, test, vi } from 'vitest';
import answers from '../../evals/replay/answers.json';
import { createBlankCase, DEFAULT_REPORT_CONFIG } from '../data/seedCases';
import { parseAdrUpdateResponse } from '../domain/adrUpdate';
import { indexEmrLocal } from '../domain/emrIndex/index';
import { dateMarkersIn, isReachableDate, isWrittenDate, readSourceDates } from '../domain/verification/numericDates';
import { verifyNumericFormulationGuard } from '../domain/verification/numericGuard';
import type { AdrCase, LlmConfig } from '../types/adr';
import { callReviewAi } from '../workspace/ai/reviewAiCall';
import { applyParsedReview } from '../workspace/reviewResult';

interface ReplayRow {
  [key: string]: string | undefined;
  drug?: string;
  term?: string;
}
interface ReplayAnswer {
  opinion?: string;
  adrRows?: ReplayRow[];
  suspectRows?: ReplayRow[];
  concomRows?: ReplayRow[];
}
const REPLAY_ANSWERS = answers as unknown as Array<{ id: string; source: string; answer: ReplayAnswer }>;

const llmConfig: LlmConfig = {
  provider: 'openAiApi',
  model: 'fixed',
  ollamaLocalUrl: '',
  ollamaCloudUrl: '',
  customBaseUrl: '',
  maskPhiForCloud: true,
  confirmPhiBeforeSend: false,
  enabledProviders: [],
  visibleModels: {},
  reasoningEffort: 'auto',
};

const v3Errors = (input: Parameters<typeof verifyNumericFormulationGuard>[0]) =>
  verifyNumericFormulationGuard(input).violations.filter((item) => item.code === 'V3' && item.severity === 'error');

const v3DateWarnings = (input: Parameters<typeof verifyNumericFormulationGuard>[0]) =>
  verifyNumericFormulationGuard(input).violations.filter(
    (item) => item.code === 'V3' && (item.details?.reason === 'date' || item.details?.reason === 'interval'),
  );

describe('격자형 검사표(날짜가 걸린 셀만 읽기, 참고치 단어 목록 없음)', () => {
  test('Layout 1: 날짜 열 머리글 탭 표(참고치 범위·하한/상한 열·빈 셀 포함)', () => {
    const withRange = [
      '검사명\t참고치\t2026-12-01\t2026-12-05',
      'ANC\t1500-8000\t3900\t420',
      'ALT\t0-40\t28\t655',
    ].join('\n');
    expect(v3Errors({ rawText: withRange, opinion: 'ANC 3900/µL에서 420/µL로 감소, ALT 28 U/L에서 655 U/L로 상승.' })).toEqual([]);
    expect(v3Errors({ rawText: withRange, opinion: 'ALT 420 U/L로 확인.' }).length).toBeGreaterThan(0);
    expect(v3Errors({ rawText: withRange, opinion: 'ANC 655/µL로 확인.' }).length).toBeGreaterThan(0);
    expect(v3Errors({ rawText: withRange, opinion: 'ANC 1500/µL로 확인.' }).length).toBeGreaterThan(0);
    expect(v3Errors({ rawText: withRange, opinion: 'ALT 40 U/L로 확인.' }).length).toBeGreaterThan(0);

    const withBounds = [
      '검사명\t하한\t상한\t2026-12-01\t2026-12-05',
      'ANC\t1500\t8000\t3900\t420',
      'ALT\t0\t40\t28\t655',
    ].join('\n');
    expect(v3Errors({ rawText: withBounds, opinion: 'ANC 420/µL, ALT 655 IU/L.' })).toEqual([]);
    expect(v3Errors({ rawText: withBounds, opinion: 'ANC 1500/µL.' }).length).toBeGreaterThan(0);
    expect(v3Errors({ rawText: withBounds, opinion: 'ANC 8000/µL.' }).length).toBeGreaterThan(0);

    const singleDateWithBounds = [
      '검사명\t2026-12-05\t하한\t상한',
      'ANC\t420\t1500\t8000',
      'ALT\t655\t0\t40',
    ].join('\n');
    expect(v3Errors({ rawText: singleDateWithBounds, opinion: 'ANC 420/µL, ALT 655 IU/L.' })).toEqual([]);
    expect(v3Errors({ rawText: singleDateWithBounds, opinion: 'ANC 8000/µL.' }).length).toBeGreaterThan(0);
    expect(v3Errors({ rawText: singleDateWithBounds, opinion: 'ALT 40 U/L.' }).length).toBeGreaterThan(0);

    const sparse = [
      '검사명\t2026-12-01\t2026-12-03\t2026-12-05',
      'ANC\t3900\t\t420',
      'ALT\t\t655\t42',
    ].join('\n');
    expect(v3Errors({ rawText: sparse, opinion: 'ANC 3900/µL, 420/µL, ALT 655 IU/L, 42 IU/L.' })).toEqual([]);
    expect(v3Errors({ rawText: sparse, opinion: 'ALT 3900 IU/L.' }).length).toBeGreaterThan(0);
  });

  test('Layout 1: 파이프(Markdown 구분선·단위 열)·다중 공백 표와 플래그/비교자/단위', () => {
    const pipe = [
      '| 검사명 | 단위 | 참고치 | 12/01 | 12/05 |',
      '| --- | --- | --- | --- | --- |',
      '| ANC | /µL | 1500-8000 | 3900 | 420 (L) |',
      '| ALT | IU/L | 0~40 | 28 | 655 H |',
      '| WBC | /µL | 4000-10000 | 5100 | <500/µL |',
      '| BT | ℃ | 36.0-37.5 | 36.6 | 38.6℃ |',
      '| BP | mmHg | - | 118/72 | 120/80 |',
    ].join('\n');
    expect(
      v3Errors({
        rawText: pipe,
        opinion: 'ANC 420/µL, ALT 655 IU/L, WBC <500/µL, BT 38.6℃, BP 120/80으로 확인되었다.',
      }),
    ).toEqual([]);
    expect(v3Errors({ rawText: pipe, opinion: 'ANC 1500/µL.' }).length).toBeGreaterThan(0);
    expect(v3Errors({ rawText: pipe, opinion: 'ALT 420 U/L.' }).length).toBeGreaterThan(0);
    expect(v3Errors({ rawText: pipe, opinion: 'WBC 500/µL.' }).length).toBeGreaterThan(0);

    const spaced = [
      '검사명    참고치      2026-12-01   2026-12-05',
      '호중구(ANC)  1500-8000   3900         420',
      'ALT [IU/L]   0-40        28           655',
      '2026-12-05  발열 38.6도 확인됨.',
    ].join('\n');
    expect(v3Errors({ rawText: spaced, opinion: 'ANC 420/µL, ALT 655 U/L, BT 38.6℃.' })).toEqual([]);
    expect(v3Errors({ rawText: spaced, opinion: 'ANC 8000/µL.' }).length).toBeGreaterThan(0);
    expect(v3Errors({ rawText: spaced, opinion: 'ALT 3900 U/L.' }).length).toBeGreaterThan(0);
  });

  test('Layout 2: 검사명 열 머리글 × 날짜 행(탭·파이프·다중 공백, 무날짜 참고치/하한/상한 행 제외)', () => {
    const tab = [
      '날짜\tWBC\tANC\tAST\tALT\tCr',
      '참고치\t4000-10000\t1500-8000\t0-40\t0-40\t0.6-1.2',
      '하한\t4000\t1500\t0\t0\t0.6',
      '상한\t10000\t8000\t40\t40\t1.2',
      '2026-12-01\t6500\t3900\t22\t28\t0.9',
      '2026-12-05\t1800\t420\t310\t655\t1.8',
      '26/12/06\t2200\t750\t200\t420\t1.5',
      '20261207\t3500\t1400\t95\t180\t1.1',
    ].join('\n');
    expect(
      v3Errors({
        rawText: tab,
        opinion: 'WBC 1800, ANC 420, AST 310, ALT 655, Cr 1.8 → 26/12/06 ANC 750, ALT 420 → 20261207 ANC 1400, Cr 1.1.',
      }),
    ).toEqual([]);
    expect(v3Errors({ rawText: tab, opinion: 'ANC 8000.' }).length).toBeGreaterThan(0);
    expect(v3Errors({ rawText: tab, opinion: 'WBC 10000.' }).length).toBeGreaterThan(0);
    expect(v3Errors({ rawText: tab, opinion: 'Cr 0.6 mg/dL.' }).length).toBeGreaterThan(0);
    expect(v3Errors({ rawText: tab, opinion: 'ALT 420.' })).toEqual([]);
    expect(v3Errors({ rawText: tab, opinion: 'AST 655.' }).length).toBeGreaterThan(0);

    const pipe = [
      '| 날짜 | ANC | ALT |',
      '| --- | --- | --- |',
      '| 참고치 | 1500-8000 | 0-40 |',
      '| 2026-12-05 | 420 | 655 |',
    ].join('\n');
    expect(v3Errors({ rawText: pipe, opinion: 'ANC 420, ALT 655.' })).toEqual([]);
    expect(v3Errors({ rawText: pipe, opinion: 'ANC 1500.' }).length).toBeGreaterThan(0);

    const spaced = [
      '날짜          ANC        ALT',
      '하한          1500       0',
      '상한          8000       40',
      '2026-12-05    420        655',
    ].join('\n');
    expect(v3Errors({ rawText: spaced, opinion: 'ANC 420, ALT 655.' })).toEqual([]);
    expect(v3Errors({ rawText: spaced, opinion: 'ANC 8000.' }).length).toBeGreaterThan(0);
  });

  test('Layout 3: 날짜+검사명 긴 형식 행 & Layout 4: 제목 줄 날짜 하루치 표', () => {
    const longFormat = [
      '2026-12-05\tANC\t/µL\t420\t1500-8000',
      '2026-12-05\tALT\tIU/L\t655\t0~40',
    ].join('\n');
    expect(v3Errors({ rawText: longFormat, opinion: 'ANC 420/µL, ALT 655 IU/L.' })).toEqual([]);
    expect(v3Errors({ rawText: longFormat, opinion: 'ANC 1500/µL.' }).length).toBeGreaterThan(0);
    expect(v3Errors({ rawText: longFormat, opinion: 'ALT 40 IU/L.' }).length).toBeGreaterThan(0);

    const captionDated = [
      '2026-12-05 검사결과',
      '검사명\t단위\t결과\t참고치',
      'ANC\t/µL\t420\t1500-8000',
      'ALT\tIU/L\t655\t0~40',
    ].join('\n');
    expect(v3Errors({ rawText: captionDated, opinion: 'ANC 420/µL, ALT 655 IU/L.' })).toEqual([]);
    expect(v3Errors({ rawText: captionDated, opinion: 'ANC 1500/µL.' }).length).toBeGreaterThan(0);
    expect(v3Errors({ rawText: captionDated, opinion: 'ALT 40 U/L.' }).length).toBeGreaterThan(0);

    // 알려진 한계: 표 내부에 날짜가 없고 위 제목 줄에만 날짜가 있는 하루치 표에서 하한·상한이 각각 다른 숫자 칸에 있으면
    // 단어 목록 없이 거를 수 없으므로 실제 값(420)은 통과하되 하한(1500)·상한(8000)은 현재 걸러지지 않는다.
    const captionSplitBounds = [
      '2026-12-05 검사결과',
      '검사명\t단위\t결과\t하한\t상한',
      'ANC\t/µL\t420\t1500\t8000',
    ].join('\n');
    expect(v3Errors({ rawText: captionSplitBounds, opinion: 'ANC 420/µL.' })).toEqual([]);
    expect(v3Errors({ rawText: captionSplitBounds, opinion: 'ANC 1500/µL.' })).toEqual([]);
  });
});

describe('원문 전체 표 파싱과 2,000자 스팬 분리 오프셋 연결', () => {
  test('2,000자에서 나뉜 긴 표도 머리글을 잃지 않고 스팬별 오프셋 격리를 유지한다', () => {
    const fillerNames = ['Na', 'K', 'Cl', 'BUN', 'Albumin', 'Calcium', 'Magnesium', 'Phosphate', 'UricAcid', 'LDH'];
    const fillerRows = Array.from({ length: 64 }, (_, index) => {
      const label = `${fillerNames[index % fillerNames.length]}_${index + 1}_synthetic_panel_item`;
      return `${label}\t0-100\t${10 + (index % 50)}\t${20 + (index % 50)}`;
    });
    const rawEmr = [
      '검사명\t참고치\t2026-12-01\t2026-12-05',
      'ANC\t1500-8000\t3900\t420',
      ...fillerRows,
      'ALT\t0-40\t28\t655',
    ].join('\n');
    expect(rawEmr.length).toBeGreaterThan(2500);

    const doc = indexEmrLocal(rawEmr, 'case_long_lab');
    expect(doc.spans.length).toBeGreaterThanOrEqual(2);
    const headerSpan = doc.spans[0];
    const altSpan = doc.spans.find((span) => span.rawExcerpt.includes('ALT\t0-40\t28\t655'));
    expect(altSpan).toBeTruthy();
    expect(altSpan!.spanId).not.toBe(headerSpan.spanId);
    expect(headerSpan.rawExcerpt).not.toContain('ALT\t0-40\t28\t655');

    expect(
      v3Errors({
        rawText: rawEmr,
        spans: doc.spans,
        opinion: 'ANC 420/µL, ALT 655 IU/L로 확인되었다.',
      }),
    ).toEqual([]);

    expect(
      v3Errors({
        rawText: rawEmr,
        spans: doc.spans,
        adrRows: [{
          term: '간효소 상승',
          timeNote: 'ALT 655 IU/L',
          evidenceSpans: [{ spanId: altSpan!.spanId, quote: 'ALT\t0-40\t28\t655' }],
        }],
      }),
    ).toEqual([]);

    expect(
      v3Errors({
        rawText: rawEmr,
        spans: doc.spans,
        adrRows: [{
          term: '간효소 상승',
          timeNote: 'ALT 655 IU/L',
          evidenceSpans: [{ spanId: headerSpan.spanId, quote: 'ANC\t1500-8000\t3900\t420' }],
        }],
      }).length,
    ).toBeGreaterThan(0);

    expect(
      v3Errors({
        spans: doc.spans,
        opinion: 'ANC 420/µL, ALT 655 IU/L로 확인되었다.',
      }),
    ).toEqual([]);
  });

  test('리뷰 경로(callReviewAi + applyParsedReview)에서 격자형 검사표 정답 의견이 보류되지 않는다', async () => {
    const rawEmr = [
      '2026-12-01 합성약 A 50mg 투여 시작. 2026-12-05 발진 및 호중구 감소.',
      '검사명\t참고치\t2026-12-01\t2026-12-05',
      'ANC\t1500-8000\t3900\t420',
      'ALT\t0-40\t28\t655',
    ].join('\n');
    const working: AdrCase = {
      ...createBlankCase(),
      id: 'case_lab_review',
      isBlank: false,
      rawEmr,
      detail: rawEmr,
    };
    const opinion = '합성약 A 50mg 투여 후 ANC 420/µL, ALT 655 IU/L이 확인되었다.';
    const reply = `\`\`\`adr-update\n${JSON.stringify({
      suspectRows: [{ drug: '합성약 A', doseNote: '50mg', startDate: '2026-12-01', action: '투여중지' }],
      adrRows: [{ term: '호중구 감소', startDate: '2026-12-05', timeNote: 'ANC 420/µL', outcome: '회복중', sae: '중대 (의학적으로 중요)' }],
      opinion,
    })}\n\`\`\``;
    const parsed = parseAdrUpdateResponse(reply);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;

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
      llmConfig,
      providerStatuses: [],
      signal: new AbortController().signal,
      reportProgress: () => undefined,
      onAttempt: () => undefined,
      callAiWithAdrJsonRetry: vi.fn(async () => ({
        live: { ok: true as const, data: { reply, providerUsed: 'synthetic', modelUsed: 'fixed', phiMasked: true } },
        parsed,
      })) as never,
    });
    expect(result.parsed?.ok).toBe(true);
    if (!result.parsed?.ok) return;
    const applied = applyParsedReview({
      working,
      parsed: result.parsed,
      sourceDetail: working.detail,
      sourceRawEmr: working.rawEmr,
      reportProgress: () => undefined,
    });
    expect(applied.confirmProposals).toEqual([]);
    expect(applied.working.opinion).toContain('ANC 420/µL');
    expect(applied.working.opinion).toContain('ALT 655 IU/L');
  });
});

describe('날짜 형식 변형(YY/MM/DD·YYYYMMDD)과 8자리 등록번호 배제', () => {
  test.each([
    '26/12/01',
    '26.12.01',
    '26-12-01',
    '26년 12월 1일',
    '20261201',
  ])('%s 표기는 기준일·간격 계산·기간 대조를 통과한다', (dateToken) => {
    const source = `${dateToken} 합성약 A 시작. 3일 뒤 발진 발생.`;
    expect(dateMarkersIn(source).map((marker) => marker.date)).toEqual(['2026-12-01']);
    expect(isWrittenDate('2026-12-01', source)).toBe(true);
    expect(isReachableDate('2026-12-04', readSourceDates(source))).toBe(true);
    expect(v3DateWarnings({ rawText: source, opinion: '2026-12-01 투여 시작. 2026-12-04(3일 후) 발진 발생.' })).toEqual([]);
  });

  test('2자리 연도가 다르면 다른 연도의 날짜로 통과시키지 않는다', () => {
    const source = '25/12/01 합성약 A 시작.';
    expect(isWrittenDate('2026-12-01', source)).toBe(false);
    expect(v3DateWarnings({ rawText: source, opinion: '2026-12-01 투여 시작.' }).map((item) => item.details?.reason)).toEqual(['date']);
  });

  test.each([
    '등록번호: 20261201',
    '등록번호(20261201)',
    '환자등록번호 20261201',
    '병록번호: 20261201',
    '차트번호 20261201',
    '환자번호: 20261201',
    '수진번호: 20261201',
    'MRN: 20261201',
    'MRN(20261201)',
    'Chart No. 20261201',
    '환자 ID: 20261201',
    'PMID: 20261201',
    'MedDRA 10023084',
    '12345678',
    '01234567',
    '20260230',
    '20260431',
    '20261301',
    '30261201',
    'P20261201',
    'A20261201',
    '202612019',
    '020261201',
  ])('등록번호·코드·비유효 숫자(%s)는 날짜로 읽지 않는다', (sample) => {
    expect(dateMarkersIn(sample)).toEqual([]);
    expect(isWrittenDate('2026-12-01', sample)).toBe(false);
  });

  test('등록번호 20261201만 있는 원문에서 2026-12-01과 2026-12-04는 모두 안내 대상이다', () => {
    const rawText = '등록번호: 20261201\n합성약 A 투여 후 3일 뒤 발진 발생.';
    expect(dateMarkersIn(rawText)).toEqual([]);
    expect(isWrittenDate('2026-12-01', rawText)).toBe(false);
    const warnings = v3DateWarnings({ rawText, opinion: '2026-12-01 투여 시작. 2026-12-04 발진.' });
    expect(warnings.filter((item) => item.details?.reason === 'date').map((item) => item.details?.date).sort()).toEqual([
      '2026-12-01',
      '2026-12-04',
    ]);
  });
});

describe('저장된 답변 66건 원문 날짜 6종 변형 회귀', () => {
  const ISO_RE = /\b(\d{4})-(\d{2})-(\d{2})\b/g;
  const FORMATTERS: Array<[string, (y: string, m: string, d: string) => string]> = [
    ['YYYY-MM-DD', (y, m, d) => `${y}-${m}-${d}`],
    ['YYYY.MM.DD', (y, m, d) => `${y}.${m}.${d}`],
    ['YYYY/MM/DD', (y, m, d) => `${y}/${m}/${d}`],
    ['YYYY년 M월 D일', (y, m, d) => `${y}년 ${Number(m)}월 ${Number(d)}일`],
    ['YY/MM/DD', (y, m, d) => `${y.slice(2)}/${m}/${d}`],
    ['YYYYMMDD', (y, m, d) => `${y}${m}${d}`],
  ];

  test('6가지 날짜 표기 모두 V3 오류 0건이고 날짜·기간 안내는 기준 표기보다 늘지 않는다', () => {
    expect(REPLAY_ANSWERS).toHaveLength(66);
    const counts = new Map<string, number>();
    const errors: string[] = [];

    for (const [label, format] of FORMATTERS) {
      let warningCount = 0;
      for (const { id, source, answer } of REPLAY_ANSWERS) {
        const transformed = source.replace(ISO_RE, (_all, y: string, m: string, d: string) => format(y, m, d));
        const result = verifyNumericFormulationGuard({
          rawText: transformed,
          opinion: answer.opinion,
          suspectRows: answer.suspectRows as never,
          concomRows: answer.concomRows as never,
          adrRows: answer.adrRows as never,
        });
        for (const item of result.violations) {
          if (item.code === 'V3' && item.severity === 'error') errors.push(`${label} ${id}: ${item.message}`);
          if (item.code === 'V3' && (item.details?.reason === 'date' || item.details?.reason === 'interval')) {
            warningCount += 1;
          }
        }
      }
      counts.set(label, warningCount);
    }

    const baseline = counts.get('YYYY-MM-DD') ?? 0;
    expect(errors).toEqual([]);
    for (const [label] of FORMATTERS) {
      expect(counts.get(label), `${label}: ${counts.get(label)} > baseline ${baseline}`).toBeLessThanOrEqual(baseline);
    }
  });
});
