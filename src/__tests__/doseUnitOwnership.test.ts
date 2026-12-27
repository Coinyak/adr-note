import { describe, expect, test } from 'vitest';
import { tagEmrSpan } from '../domain/emrIndex/contextTagger';
import { buildDoseGrounding, validateDoseText } from '../domain/verification/numericDosing';
import { deriveKnownDrugs, drugKeyForRow } from '../domain/verification/numericEvidence';
import { verifyNumericFormulationGuard } from '../domain/verification/numericGuard';

const dosageErrors = (input: Parameters<typeof verifyNumericFormulationGuard>[0]) =>
  verifyNumericFormulationGuard(input).violations
    .filter((item) => item.severity === 'error' && item.details?.reason === 'dosage')
    .map((item) => `${item.details?.kind}.${item.details?.field}:${item.details?.value}`);

describe('V3 단독 U 함량 표기와 약물 귀속 정합성', () => {
  test('제품명+공백+단독 U+제형이 원문과 인용에 일치하면 근거로 인정하고 오탐하지 않는다', () => {
    const d = deriveKnownDrugs([{ drug: 'Example 50U vial' }]);
    expect(d).toEqual(['Example']);

    const g = buildDoseGrounding('Order: Example 50U vial', d);
    expect(g.facts).toHaveLength(1);
    expect(g.facts[0]).toMatchObject({ normalized: '50iu', drug: 'Example' });

    const rowDrug = drugKeyForRow('Example 50U vial');
    expect(validateDoseText('Example 50U vial', g, g, { rowDrug })).toEqual([]);
    expect(validateDoseText('50U', g, g, { rowDrug })).toEqual([]);

    const spans = [{ spanId: 'S0001', rawExcerpt: 'Order: Example 50U vial' }];
    expect(dosageErrors({
      rawText: spans[0].rawExcerpt,
      spans,
      suspectRows: [{
        drug: 'Example 50U vial',
        dose: '50U',
        evidenceSpans: [{ spanId: 'S0001', quote: 'Example 50U vial' }],
      }] as unknown as Parameters<typeof verifyNumericFormulationGuard>[0]['suspectRows'],
    })).toEqual([]);
  });

  test('공백이 들어간 U·한글 제형 표기도 약물 소유를 유지하며 하이픈·단어 내부는 훼손하지 않는다', () => {
    expect(deriveKnownDrugs([{ drug: '합성약 A 50 U 바이알' }])).toEqual(['합성약 A']);
    expect(deriveKnownDrugs([{ drug: 'Pen-G 50U vial' }])).toEqual(['Pen-G']);
    expect(deriveKnownDrugs([{ drug: 'Penicillin 50U vial' }])).toEqual(['Penicillin']);

    const g = buildDoseGrounding('처방: 합성약 A 50 U 바이알', ['합성약 A']);
    expect(g.facts).toHaveLength(1);
    expect(g.facts[0]).toMatchObject({ normalized: '50iu', drug: '합성약 A' });
  });

  test('제품명에 함량이 내장돼도 다른 약의 같은 용량으로는 통과하지 않는다', () => {
    const spans = [{ spanId: 'S0001', rawExcerpt: 'Order: Other 50U vial. Example 20U vial.' }];
    expect(dosageErrors({
      rawText: spans[0].rawExcerpt,
      spans,
      suspectRows: [{
        drug: 'Example 50U vial',
        dose: '50U',
        evidenceSpans: [{ spanId: 'S0001', quote: 'Example 20U vial.' }],
      }] as unknown as Parameters<typeof verifyNumericFormulationGuard>[0]['suspectRows'],
      concomRows: [{
        drug: 'Other 50U vial',
        dose: '50U',
        evidenceSpans: [{ spanId: 'S0001', quote: 'Other 50U vial.' }],
      }] as unknown as Parameters<typeof verifyNumericFormulationGuard>[0]['concomRows'],
    })).toEqual(['suspect.drug:50iu', 'suspect.dose:50iu']);

    // 원문/인용에 대상 약 자체가 없고 다른 약만 같은 용량을 가진 경우도 차단한다.
    const otherOnlySpan = [{ spanId: 'S0001', rawExcerpt: 'Order: Other 50U vial.' }];
    expect(dosageErrors({
      rawText: otherOnlySpan[0].rawExcerpt,
      spans: otherOnlySpan,
      suspectRows: [{
        drug: 'Example 50U vial',
        dose: '50U',
        evidenceSpans: [{ spanId: 'S0001', quote: 'Other 50U vial.' }],
      }] as unknown as Parameters<typeof verifyNumericFormulationGuard>[0]['suspectRows'],
      concomRows: [{
        drug: 'Other 50U vial',
        evidenceSpans: [{ spanId: 'S0001', quote: 'Other 50U vial.' }],
      }] as unknown as Parameters<typeof verifyNumericFormulationGuard>[0]['concomRows'],
    })).toEqual(['suspect.drug:50iu', 'suspect.dose:50iu']);

    // 다른 약이 knownDrugs에 없어도 제형 단어만으로 미귀속 용량을 허용하지 않는다.
    const unknownOther = buildDoseGrounding('Order: Other 50U vial. Example started.', ['Example']);
    expect(unknownOther.facts).toEqual([]);
  });

  test('인용 구간 밖에 있는 용량이나 인용 안에 약/용량이 없는 경우는 계속 보류한다', () => {
    const spans = [
      { spanId: 'S0001', rawExcerpt: 'Order: Example 50U vial' },
      { spanId: 'S0002', rawExcerpt: '2026-03-03 전신 발진 발생함.' },
    ];
    expect(dosageErrors({
      rawText: spans.map((s) => s.rawExcerpt).join('\n'),
      spans,
      suspectRows: [{
        drug: 'Example 50U vial',
        dose: '50U',
        evidenceSpans: [{ spanId: 'S0002', quote: '전신 발진 발생함.' }],
      }] as unknown as Parameters<typeof verifyNumericFormulationGuard>[0]['suspectRows'],
    })).toEqual(['suspect.drug:50iu', 'suspect.dose:50iu']);
  });

  test('AST/ALT 등 검사값·단독 U·부분 일치 약명은 용량 근거로 읽지 않는다', () => {
    expect(buildDoseGrounding('AST 50U, ALT 30 U, AST/ALT 30/31 U, CK 180 U/L', ['Example']).facts).toEqual([]);
    expect(buildDoseGrounding('Lab note: 50U checked.', ['Example']).facts).toEqual([]);
    expect(buildDoseGrounding('Order: NonExample 50U vial', ['Example']).facts).toEqual([]);
    const spans = [{ spanId: 'S0001', rawExcerpt: 'Order: Example 50U vial. AST 30U.' }];
    expect(dosageErrors({
      rawText: spans[0].rawExcerpt,
      spans,
      suspectRows: [{
        drug: 'Example 30U vial',
        dose: '30U',
        evidenceSpans: [{ spanId: 'S0001', quote: 'Order: Example 50U vial. AST 30U.' }],
      }] as unknown as Parameters<typeof verifyNumericFormulationGuard>[0]['suspectRows'],
    })).toEqual(['suspect.drug:30iu', 'suspect.dose:30iu']);
  });

  test('미기재 용량과 10배 자릿수 오류는 계속 오류로 차단한다', () => {
    const spans = [{ spanId: 'S0001', rawExcerpt: 'Order: Example 50U vial' }];
    for (const badDose of ['75U', '500U']) {
      expect(dosageErrors({
        rawText: spans[0].rawExcerpt,
        spans,
        suspectRows: [{
          drug: 'Example 50U vial',
          dose: badDose,
          evidenceSpans: [{ spanId: 'S0001', quote: 'Example 50U vial' }],
        }] as unknown as Parameters<typeof verifyNumericFormulationGuard>[0]['suspectRows'],
      }), badDose).toEqual([`suspect.dose:${badDose.toLowerCase().replace('u', 'iu')}`]);
    }
  });

  test('약 이름 함량·제형 인식과 처방(ordered_only) 투약 사실 판별은 혼동하지 않는다', () => {
    const span = {
      sourceId: 's1', caseId: 'c1', spanId: 'S0001', seq: 0, nodeLevel: 2,
      docType: 'order', sectionKind: 'order', charStart: 0, charEnd: 23,
      lineStart: 1, lineEnd: 1, rawExcerpt: 'Order: Example 50U vial',
    };
    expect(tagEmrSpan(span).adminStatus).toBe('ordered_only');
  });
});
