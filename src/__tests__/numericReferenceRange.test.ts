import { describe, expect, test } from 'vitest';
import { verifyNumericFormulationGuard } from '../domain/verification/numericGuard';

const rangeViolations = (input: Parameters<typeof verifyNumericFormulationGuard>[0]) =>
  verifyNumericFormulationGuard(input).violations.filter((item) => item.code === 'V3');

describe('자유서술 참고범위 쌍·출력 위치 검증', () => {
  const hbSource = 'Hb 8.1 (참고범위 12~16 g/dL)';

  test('동일 참고범위 쌍은 warning으로 두고 관측값과 참고범위를 섞거나 순서를 뒤집거나 단위가 다르면 error로 막는다', () => {
    for (const field of ['opinion', 'detail'] as const) {
      const copied = rangeViolations({ rawText: hbSource, [field]: 'Hb 12~16 g/dL' });
      expect(copied, field).toHaveLength(1);
      expect(copied[0].severity, field).toBe('warning');

      const mixedObservedAndRef = rangeViolations({ rawText: hbSource, [field]: 'Hb 8.1~16 g/dL' });
      expect(mixedObservedAndRef, field).toHaveLength(1);
      expect(mixedObservedAndRef[0].severity, field).toBe('error');

      const mixedLow = rangeViolations({ rawText: hbSource, [field]: 'Hb 8.1~12 g/dL' });
      expect(mixedLow, field).toHaveLength(1);
      expect(mixedLow[0].severity, field).toBe('error');

      const reversed = rangeViolations({ rawText: hbSource, [field]: 'Hb 16~12 g/dL' });
      expect(reversed, field).toHaveLength(1);
      expect(reversed[0].severity, field).toBe('error');

      const wrongUnit = rangeViolations({ rawText: hbSource, [field]: 'Hb 12~16 mg/dL' });
      expect(wrongUnit, field).toHaveLength(1);
      expect(wrongUnit[0].severity, field).toBe('error');
    }

    const rowMixed = rangeViolations({
      rawText: hbSource,
      adrRows: [{ term: '빈혈', timeNote: 'Hb 8.1~16 g/dL' }],
    });
    expect(rowMixed).toHaveLength(1);
    expect(rowMixed[0].severity).toBe('error');

    const rowCopied = rangeViolations({
      rawText: hbSource,
      adrRows: [{ term: '빈혈', timeNote: 'Hb 12~16 g/dL' }],
    });
    expect(rowCopied).toHaveLength(1);
    expect(rowCopied[0].severity).toBe('warning');
  });

  test('서로 다른 참고범위의 두 끝점을 섞어 만든 조합은 error로 막고 각각의 동일 쌍만 warning으로 둔다', () => {
    const twoRefs = 'Hb 8.1 (참고범위 12~16 g/dL). 참고범위 11~14 g/dL.';
    expect(rangeViolations({ rawText: twoRefs, opinion: 'Hb 12~16 g/dL' }).map((item) => item.severity)).toEqual(['warning']);
    expect(rangeViolations({ rawText: twoRefs, opinion: 'Hb 11~14 g/dL' }).map((item) => item.severity)).toEqual(['warning']);
    expect(rangeViolations({ rawText: twoRefs, opinion: 'Hb 12~14 g/dL' }).map((item) => item.severity)).toEqual(['error']);
    expect(rangeViolations({ rawText: twoRefs, opinion: 'Hb 11~16 g/dL' }).map((item) => item.severity)).toEqual(['error']);
    expect(rangeViolations({ rawText: twoRefs, detail: 'Hb 12~14 g/dL' }).map((item) => item.severity)).toEqual(['error']);

    const consumedRef = 'Hb 8.1 (참고범위 12~16 g/dL). 참고범위 Hb 11~14 g/dL.';
    expect(rangeViolations({ rawText: consumedRef, opinion: 'Hb 11~14 g/dL' }).map((item) => item.severity)).toEqual(['warning']);
    expect(rangeViolations({ rawText: consumedRef, opinion: 'Hb 12~14 g/dL' }).map((item) => item.severity)).toEqual(['error']);
  });

  test('같은 문장에 참고범위 표기가 함께 있어도 앞선 환자 값 주장에는 warning을 남긴다', () => {
    const text = 'Hb 12~16 g/dL. 참고범위 Hb 12~16 g/dL';
    for (const field of ['opinion', 'detail'] as const) {
      const found = rangeViolations({ rawText: hbSource, [field]: text });
      expect(found, field).toHaveLength(1);
      expect(found[0].severity, field).toBe('warning');
    }

    const rowFound = rangeViolations({
      rawText: hbSource,
      adrRows: [{ term: '빈혈', timeNote: text }],
    });
    expect(rowFound).toHaveLength(1);
    expect(rowFound[0].severity).toBe('warning');

    const reversedOrder = rangeViolations({
      rawText: hbSource,
      opinion: '참고범위 Hb 12~16 g/dL. Hb 12~16 g/dL',
    });
    expect(reversedOrder).toHaveLength(1);
    expect(reversedOrder[0].severity).toBe('warning');

    const refOnly = rangeViolations({
      rawText: hbSource,
      opinion: '참고범위 Hb 12~16 g/dL',
    });
    expect(refOnly).toEqual([]);
  });

  test('기준 문맥의 범위를 그대로 옮긴 의견에는 위반이 없고 관측값과 섞으면 error로 막는다', () => {
    const hrSource = 'HR 88. 심박수 90~110으로 기준보다 높음';
    expect(rangeViolations({ rawText: hrSource, opinion: hrSource })).toEqual([]);
    expect(rangeViolations({
      rawText: hrSource,
      adrRows: [{ term: '빈맥', timeNote: hrSource }],
    })).toEqual([]);
    expect(rangeViolations({ rawText: hrSource, opinion: 'HR 88~110' }).map((item) => item.severity)).toEqual(['error']);
    expect(rangeViolations({ rawText: hrSource, opinion: 'HR 90~110' }).map((item) => item.severity)).toEqual(['warning']);
  });

  test('단위 뒤에 적힌 참고범위도 관측값과 섞지 않고, 다음 칸·다음 줄의 기준 문구로 측정값을 빼지 않는다', () => {
    const severities = (rawText: string, opinion: string) => rangeViolations({ rawText, opinion }).map((item) => item.severity);
    for (const source of ['Hb 8.1 (12~16 g/dL 참고범위)', 'Hb 8.1, 12~16 g/dL 정상범위']) {
      expect(severities(source, 'Hb 8.1~16 g/dL'), source).toEqual(['error']);
      expect(severities(source, 'Hb 12~16 g/dL'), source).toEqual(['warning']);
    }
    for (const source of [
      'AST 45 U/L\n검사\t결과\t단위\t판정\nAST\t120\tU/L\t상한 초과',
      'AST 45 U/L\nAST\t120\tU/L\n참고범위 10~40',
    ]) {
      expect(severities(source, 'AST 120 U/L'), source).toEqual([]);
      expect(severities(source, 'AST 130 U/L'), source).toEqual(['error']);
    }
    expect(severities('심전도 정상\nHb 8.3 g/dL', 'Hb 9.3 g/dL')).toEqual(['error']);
  });

  test('다른 뜻의 글자가 붙은 숫자로 만든 범위는 표시 없이 통과하지 않는다', () => {
    for (const [source, opinion] of [
      ['Hb 12.1 g/dL, 2~3tab 복용', 'Hb 2~3 g/dL'],
      ['Hb 12.1 g/dL, 2~3hr 후 재검', 'Hb 2~3 g/dL'],
      ['Hb 12.1 g/dL, 2tab 복용', 'Hb 2~12.1 g/dL'],
      ['CRP 0.5 → 12.4~15.1bcf', 'CRP 12.4~15.1'],
    ]) expect(rangeViolations({ rawText: source, opinion }).map((item) => item.severity), source).toEqual(['warning']);
  });

  test('원문에 없는 범위는 기준·참고라는 말이 붙어 있어도 검사에서 빼지 않는다', () => {
    for (const opinion of ['심박수 150~170으로 기준보다 높음', 'HR 150~170 기준치 초과', 'HR 88~170 참고범위 초과']) {
      expect(rangeViolations({ rawText: 'HR 88', opinion }).map((item) => item.severity), opinion).toEqual(['error']);
      expect(rangeViolations({ rawText: 'HR 88', detail: opinion }).map((item) => item.severity), opinion).toEqual(['error']);
    }
  });

  test('실제 관측 스팬 조합과 단일값은 통과하고 표 참고치 열은 계속 제외한다', () => {
    const spans = [
      { spanId: 'S1', rawExcerpt: 'Hb 8.1 (참고범위 12~16 g/dL)' },
      { spanId: 'S2', rawExcerpt: 'Hb 9.4' },
    ];
    expect(rangeViolations({
      rawText: spans.map((span) => span.rawExcerpt).join('\n'),
      spans,
      opinion: 'Hb 8.1~9.4 g/dL',
    })).toEqual([]);
    expect(rangeViolations({
      rawText: spans.map((span) => span.rawExcerpt).join('\n'),
      spans,
      opinion: 'Hb 8.1~16 g/dL',
    }).map((item) => item.severity)).toEqual(['error']);

    const tableSource = '검사명\t참고치\t2026-12-05\nHb\t12~16 g/dL\t8.1';
    expect(rangeViolations({ rawText: tableSource, opinion: 'Hb 12~16 g/dL' }).map((item) => item.severity)).toEqual(['error']);
    expect(rangeViolations({ rawText: tableSource, detail: 'Hb 12~16 g/dL' }).map((item) => item.severity)).toEqual(['error']);
  });
});
