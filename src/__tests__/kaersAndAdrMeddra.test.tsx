import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { createBlankCase } from '../data/seedCases';
import { KaersTabPanel } from '../components/rightpanel/KaersTabPanel';
import { auditKaersCompleteness } from '../utils/kaersAudit';
import { A4AdrTable } from '../components/a4/A4AdrTable';
import type { AdrCase } from '../types/adr';

afterEach(() => {
  cleanup();
});

describe('KaersTabPanel and A4AdrTable MedDRA consistency', () => {
  test('KAERS 탭은 중복 괄호 없는 MedDRA 표기, 비어 있지 않은 meta, CTCAE와 쌍별 평가를 함께 복사한다', () => {
    const sample: AdrCase = {
      ...createBlankCase(),
      id: 'kaers_1',
      title: '합성 KAERS 보고',
      dateSort: '2026-07-02',
      meta: [
        { k: '성명', v: '가상환자' },
        { k: '등록번호', v: '   ' },
        { k: '성별/연령', v: '남/65세' },
      ],
      suspectRows: [
        { drug: '가상약A', kpicQuery: '', dose: '10mg', doseNote: '', freq: '1', interval: '1', startDate: '2026-06-30', endDate: '', indication: '', meddraCode: '', action: '중단', rechallenge: '모름', lot: '' },
      ],
      adrRows: [
        { term: '발진', meddra: '발진 (10037844)', startDate: '2026-07-01', endDate: '', timeNote: '', outcome: '회복됨', sae: '비중대', action: '중단' },
      ],
      opinion: '합성 검토의견입니다.',
      evalSummary: {
        who: 'Possible (가능함)',
        kor: '가능함 (3점)',
        naranjo: '가능함 (3점)',
        ctcae: 'CTCAE Grade 2',
        conditions: [],
        kaersBox: '-',
        emrBox: '-',
        doubts: [],
        pairEvals: [
          { id: 'p1', drug: '가상약A', term: '발진', who: 'Possible (가능함)', kor: '가능함', naranjo: '3', ctcae: '2', sae: '비중대', outcome: '회복됨', source: 'ai', gradeConflict: 'AI 상향 근거 불일치, 규칙 등급 유지' },
          { id: 'p_stale', drug: '가상약A', term: '삭제된이상반응', who: 'Probable (상당히 확실함)', kor: '상당히 확실함', naranjo: '6', ctcae: '', sae: '비중대', outcome: '회복됨', source: 'rule' },
        ],
      },
    };
    const onCopyText = vi.fn();
    render(<KaersTabPanel curCase={sample} audit={auditKaersCompleteness(sample)} onCopyText={onCopyText} />);

    const copyText = screen.getByRole('region', { name: 'KAERS 8탭 복사' }).textContent || '';
    expect(copyText).toContain('발진(10037844)');
    expect(copyText).not.toContain('발진(발진 (10037844))');
    expect(copyText).toContain('성명: 가상환자 / 성별/연령: 남/65세');
    expect(copyText).not.toContain('등록번호:');
    expect(copyText).toContain('CTCAE Grade 2');
    expect(copyText).toContain('가상약A — 발진');
    expect(copyText).not.toContain('AI 추정·근거 확인 필요');
    expect(copyText).not.toContain('AI 상향 근거 불일치, 규칙 등급 유지');
    expect(copyText).not.toContain('삭제된이상반응');

    fireEvent.click(screen.getByRole('button', { name: '전체 복사' }));
    expect(onCopyText).toHaveBeenCalledTimes(1);
    expect(onCopyText.mock.calls[0][0]).toContain('발진(10037844)');
    expect(onCopyText.mock.calls[0][0]).toContain('CTCAE: CTCAE Grade 2');
    expect(onCopyText.mock.calls[0][0]).not.toContain('AI 추정·근거 확인 필요');
    expect(onCopyText.mock.calls[0][0]).not.toContain('삭제된이상반응');
  });

  test('A4AdrTable에서 이상반응명을 변경하면 이전 MedDRA 코드가 지워지고, 공백만 바뀌면 유지된다', () => {
    let curCase: AdrCase = {
      ...createBlankCase(),
      adrRows: [
        { term: '발진', meddra: '발진 (10037844)', meddraLabel: '발진', startDate: '2026-07-01', endDate: '', timeNote: '', outcome: '', sae: '', action: '' },
      ],
    };
    const onUpdateCase = vi.fn((updater: (prev: AdrCase) => AdrCase) => {
      curCase = updater(curCase);
    });
    const { rerender } = render(
      <A4AdrTable curCase={curCase} onUpdateCase={onUpdateCase} pairEvals={[]} expandedAdrEval={null} setExpandedAdrEval={vi.fn()} />,
    );

    const input = screen.getByLabelText('이상반응명 1');
    fireEvent.change(input, { target: { value: '발진 ' } });
    expect(curCase.adrRows[0].meddra).toBe('발진 (10037844)');

    rerender(<A4AdrTable curCase={curCase} onUpdateCase={onUpdateCase} pairEvals={[]} expandedAdrEval={null} setExpandedAdrEval={vi.fn()} />);
    fireEvent.change(screen.getByLabelText('이상반응명 1'), { target: { value: '가려움증' } });
    expect(curCase.adrRows[0].term).toBe('가려움증');
    expect(curCase.adrRows[0].meddra).toBe('');
    expect(curCase.adrRows[0].meddraLabel).toBeUndefined();
  });
});
