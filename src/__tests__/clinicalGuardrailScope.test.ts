import { describe, expect, test } from 'vitest';
import { verifySpanConTextGuard } from '../domain/verification/spanGuard';
import { dropV1BlockedRows, normalizeStepAExtraction, parseStepCReply } from '../workspace/ai/longEmrPipelineSupport';
import { mergeStepARepair } from '../workspace/ai/repairMerge';

const annotation = (spanId: string, polarity: string, adminStatus = 'unknown') => ({
  sourceId: 's',
  spanId,
  polarity,
  temporality: 'current',
  adminStatus,
  experiencer: 'patient',
  entities: [],
  riskSignals: [],
});

describe('V1 근거 구절 범위와 행 보존', () => {
  const spans = [
    { spanId: 'S1', sourceId: 's', rawExcerpt: '발진 발생, 오심 없음', sectionKind: 'progress', docType: 'note' },
    { spanId: 'S2', sourceId: 's', rawExcerpt: '어지럼 발생', sectionKind: 'progress', docType: 'note' },
  ];
  const annotations = [annotation('S1', 'negated'), annotation('S2', 'affirmed')];

  test('같은 스팬의 다른 절 부정어는 인용 구절의 문맥을 오염시키지 않는다', () => {
    const result = verifySpanConTextGuard({
      adrRows: [
        { term: '발진', evidenceSpans: [{ spanId: 'S1', quote: '발진 발생' }] },
        { term: '오심', evidenceSpans: [{ spanId: 'S1', quote: '오심 없음' }] },
      ],
      spans,
      annotations,
      sourceText: '발진 발생, 오심 없음',
    });
    expect(result.violations.some((item) => item.rowKey === '발진')).toBe(false);
    expect(result.violations.some((item) => item.rowKey === '오심' && item.severity === 'error')).toBe(true);
  });

  test('공백 차이로 원문 위치를 못 찾아도 인용 구절 자체 문맥으로 판정한다', () => {
    const result = verifySpanConTextGuard({
      adrRows: [{ term: '발진', evidenceSpans: [{ spanId: 'S1', quote: '발진  발생' }] }],
      spans,
      annotations,
      sourceText: '발진 발생, 오심 없음',
    });
    expect(result.violations.some((item) => item.severity === 'error')).toBe(false);
  });

  test('유효 근거가 함께 있는 행은 경고만 남기고 유지하며 같은 이름의 정상 행도 삭제하지 않는다', () => {
    const rows = {
      adrRows: [
        { term: '발진', evidenceSpans: [{ spanId: 'S1', quote: '발진 발생' }] },
        { term: '발진', evidenceSpans: [{ spanId: 'S1', quote: '오심 없음' }] },
        { term: '발진' },
        { term: '어지럼', evidenceSpans: [{ spanId: 'S2', quote: '어지럼 발생' }] },
      ],
      suspectRows: [],
      concomRows: [],
      pairEvals: [],
      questions: [],
    } as unknown as ReturnType<typeof normalizeStepAExtraction>;
    const v1 = verifySpanConTextGuard({ ...rows, spans, annotations, sourceText: '발진 발생, 오심 없음' });
    const errors = v1.violations.filter((item) => item.code === 'V1' && item.severity === 'error');
    expect(errors.map((item) => item.details?.quote)).toEqual(['오심 없음']);
    const dropped = dropV1BlockedRows(rows, v1.violations);
    expect(dropped.adrRows.map((row) => `${row.term}:${row.evidenceSpans?.[0]?.quote ?? ''}`)).toEqual([
      '발진:발진 발생',
      '발진:',
      '어지럼:어지럼 발생',
    ]);
  });

  test('제외 문맥 근거 옆의 다른 증상 활성 스팬은 대상 행을 살리지 못한다', () => {
    const result = verifySpanConTextGuard({
      adrRows: [{
        term: '발진',
        evidenceSpans: [
          { spanId: 'S1', quote: '오심 없음' },
          { spanId: 'S2', quote: '어지럼 발생' },
        ],
      }],
      spans,
      annotations,
      sourceText: '발진 발생, 오심 없음\n어지럼 발생',
    });
    expect(result.violations.some((item) => item.code === 'V1' && item.severity === 'error')).toBe(true);
  });

  test('쉼표로 나열된 공유 부정문의 일부 품목은 부정으로 유지한다', () => {
    const sharedSpan = [{ spanId: 'S3', sourceId: 's', rawExcerpt: '발진, 가려움, 오심 없음', sectionKind: 'progress', docType: 'note' }];
    const result = verifySpanConTextGuard({
      adrRows: [{ term: '발진', evidenceSpans: [{ spanId: 'S3', quote: '발진' }] }],
      spans: sharedSpan,
      annotations: [annotation('S3', 'negated')],
      sourceText: '발진, 가려움, 오심 없음',
    });
    expect(result.violations.some((item) => item.code === 'V1' && item.severity === 'error')).toBe(true);
  });

  test('스팬 ID 없는 인용 구절도 원문 실존과 문맥을 검사한다', () => {
    const valid = verifySpanConTextGuard({
      adrRows: [{ term: '발진', evidenceSpans: [{ quote: '발진 발생' }] }],
      suspectRows: [],
      concomRows: [],
      sourceText: '발진 발생, 오심 없음',
    });
    expect(valid.violations).toHaveLength(0);
    const fabricated = verifySpanConTextGuard({
      adrRows: [{ term: '발진', evidenceSpans: [{ quote: '발진이 심해졌다' }] }],
      suspectRows: [],
      concomRows: [],
      sourceText: '발진 발생, 오심 없음',
    });
    expect(fabricated.violations.some((item) => item.code === 'V1' && item.severity === 'error')).toBe(true);
    const negatedQuote = verifySpanConTextGuard({
      adrRows: [{ term: '발진', evidenceSpans: [{ quote: '발진 없음' }] }],
      suspectRows: [],
      concomRows: [],
      sourceText: '발진 없음',
    });
    expect(negatedQuote.violations.some((item) => item.code === 'V1' && item.severity === 'error')).toBe(true);
    const heldQuote = verifySpanConTextGuard({
      adrRows: [],
      suspectRows: [{ drug: '합성약 A', evidenceSpans: [{ quote: '합성약 A 보류' }] }],
      concomRows: [],
      sourceText: '합성약 A 보류',
    });
    expect(heldQuote.violations.some((item) => item.code === 'V1' && item.severity === 'error')).toBe(true);
  });
});

describe('국소 수리 범위 밖 정보 보존', () => {
  const initial = {
    patient: { sexAge: '여/60세', dept: '내과' },
    adrRows: [
      { term: '두통', meddra: '', startDate: '2026-01-01', endDate: '', timeNote: '', outcome: '회복됨', sae: '비중대', action: '', evidenceSpans: [{ spanId: 'S1', quote: '두통' }] },
      { term: '발진', meddra: '', startDate: '2026-01-02', endDate: '', timeNote: '', outcome: '회복중', sae: '비중대', action: '', evidenceSpans: [{ spanId: 'S9', quote: '없는 인용' }] },
    ],
    suspectRows: [{ drug: '합성약 A', kpicQuery: '합성약 A', dose: '10mg', doseNote: '', freq: '1', interval: '1', startDate: '2026-01-01', endDate: '', indication: '', meddraCode: '', action: '', rechallenge: '모름', lot: '' }],
    concomRows: [],
    pairEvals: [{ term: '두통', drug: '합성약 A' }],
    clinicalReasoning: { onset: '원문 근거', limitations: '유지' },
    questions: ['보존할 질문'],
  };
  const violation = { code: 'V1' as const, severity: 'error' as const, message: '인용 오류', rowKey: '발진', spanId: 'S9' };

  test('Step A 수리 응답이 일부 행만 반환해도 대상 밖 행·필드를 보존한다', () => {
    const raw = {
      patient: { sexAge: '남/70세' },
      adrRows: [{ term: '발진', outcome: '회복됨', evidenceSpans: [{ spanId: 'S1', quote: '두통' }] }],
      pairEvals: [],
      questions: [],
    };
    const recovered = mergeStepARepair(initial, normalizeStepAExtraction(raw), raw, [violation]);
    expect(recovered.adrRows.map((row) => row.term)).toEqual(['두통', '발진']);
    expect(recovered.adrRows[1]).toMatchObject({ outcome: '회복됨', startDate: '2026-01-02' });
    expect(recovered.adrRows[1].evidenceSpans?.[0]?.quote).toBe('두통');
    expect(recovered.suspectRows[0].drug).toBe('합성약 A');
    expect(recovered.patient).toEqual({ sexAge: '여/60세', dept: '내과' });
    expect(recovered.pairEvals).toEqual([{ term: '두통', drug: '합성약 A' }]);
    expect(recovered.clinicalReasoning).toEqual({ onset: '원문 근거', limitations: '유지' });
    expect(recovered.questions).toEqual(['보존할 질문']);
  });

  test('위반 대상이 아닌 같은 키의 중복 행과 수리 응답에 그대로 돌아온 비대상 행을 보존한다', () => {
    const duplicateInitial = {
      ...initial,
      adrRows: [
        { ...initial.adrRows[0], term: '발진', evidenceSpans: [{ spanId: 'S1', quote: '발진 발생' }] },
        { ...initial.adrRows[1], term: '발진', evidenceSpans: [{ spanId: 'S9', quote: '없는 인용' }] },
        initial.adrRows[0],
      ],
    };
    const raw = {
      adrRows: [
        { term: '발진', outcome: '회복됨', evidenceSpans: [{ spanId: 'S1', quote: '발진 발생' }] },
        { term: '두통', outcome: '', evidenceSpans: [{ spanId: 'S1', quote: '두통' }] },
      ],
    };
    const recovered = mergeStepARepair(duplicateInitial, normalizeStepAExtraction(raw), raw, [violation]);
    expect(recovered.adrRows.filter((row) => row.term === '발진')).toHaveLength(2);
    const headache = recovered.adrRows.find((row) => row.term === '두통');
    expect(headache?.outcome).toBe('회복됨');
  });

  test('행 식별 정보가 없는 키 단위 위반은 중복 키 행을 삭제하지 않는다', () => {
    const duplicateInitial = {
      ...initial,
      adrRows: [
        initial.adrRows[0],
        { ...initial.adrRows[0] },
      ],
    };
    const raw = { adrRows: [{ term: '두통', outcome: '회복중', evidenceSpans: [{ spanId: 'S1', quote: '두통' }] }] };
    const recovered = mergeStepARepair(duplicateInitial, normalizeStepAExtraction(raw), raw, [{
      code: 'V1', severity: 'error', message: '두통 인용 오류', rowKey: '두통',
    }]);
    expect(recovered.adrRows).toHaveLength(2);
    expect(recovered.adrRows[0].outcome).toBe('회복됨');
  });

  test('Step C 수리 응답이 의견만 반환해도 이전 쌍·등급·상세내용·의견·문항을 보존한다', () => {
    const pairs = [{
      term: '발진',
      drug: '합성약 A',
      who: 'Possible (가능함)',
      kor: '5점 (Possible)',
      korItems: [
        { label: '1. 시간적 선후관계', state: 'ok' as const, score: 3, note: '기존' },
        { label: '2. 감량 또는 중단', state: 'na' as const, score: 0, note: '기존2' },
      ],
    }];
    const fixed = parseStepCReply(
      '{"opinion":"수정된 검토의견","causality":{"pairs":[{"term":"발진","drug":"합성약 A","korItems":[{"label":"2. 감량 또는 중단","state":"ok","score":3,"note":"수리"}]}]}}',
      pairs,
      '기존 상세내용',
      'Possible (가능함)',
      '기존 검토의견',
    );
    expect(fixed.opinion).toBe('수정된 검토의견');
    expect(fixed.detail).toBe('기존 상세내용');
    expect(fixed.aiWho).toBe('Possible (가능함)');
    expect(fixed.aiPairs[0].korItems).toHaveLength(2);
    expect(fixed.aiPairs[0].korItems?.[0]).toMatchObject({ label: '1. 시간적 선후관계', state: 'ok', score: 3, note: '기존' });
    expect(fixed.aiPairs[0].korItems?.[1]).toMatchObject({ label: '2. 감량 또는 중단', state: 'ok', score: 3, note: '수리' });
    const unchanged = parseStepCReply('{}', pairs, '기존 상세내용', 'Possible (가능함)', '기존 검토의견');
    expect(unchanged).toEqual({
      opinion: '기존 검토의견',
      detail: '기존 상세내용',
      aiWho: 'Possible (가능함)',
      aiPairs: pairs,
    });
  });
});

