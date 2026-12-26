import { render, screen } from '@testing-library/react';
import { describe, expect, test, vi } from 'vitest';
import { KaersTabPanel } from '../components/rightpanel/KaersTabPanel';
import { createBlankCase } from '../data/seedCases';
import type { AdrCase, AdrRow, SuspectRow } from '../types/adr';
import { auditKaersCompleteness } from '../utils/kaersAudit';
import type { ReviewVerificationSummary } from '../workspace/ai/reviewVerification';
import { kaersCopyWarnings } from '../workspace/kaersReportText';

const makeSuspect = (over: Partial<SuspectRow> = {}): SuspectRow => ({
  drug: '합성약 A 10mg',
  kpicQuery: '',
  dose: '10mg',
  doseNote: '',
  freq: '1',
  interval: '1',
  startDate: '2026-12-01',
  endDate: '',
  indication: '',
  meddraCode: '',
  action: '투여중지',
  rechallenge: '모름',
  lot: '',
  ...over,
});

const makeAdr = (over: Partial<AdrRow> = {}): AdrRow => ({
  term: '발진',
  meddra: '',
  startDate: '2026-12-02',
  endDate: '',
  timeNote: '',
  outcome: '회복됨',
  sae: '비중대',
  action: '',
  ...over,
});

const makeCaseDoc = (over: Partial<AdrCase> = {}): AdrCase => ({
  ...createBlankCase(),
  id: 'case_reopened',
  isBlank: false,
  rawEmr: '2026-12-01 합성약 A 10mg 투여. ANC 420/µL.',
  detail: '2026-12-01 합성약 A 10mg 투여. ANC 420/µL.',
  opinion: '',
  suspectRows: [makeSuspect()],
  adrRows: [makeAdr()],
  ...over,
});

const makeStaleSummary = (
  caseId: string,
  violations: ReviewVerificationSummary['violations'],
): ReviewVerificationSummary => ({
  caseId,
  source: 'decomposed',
  violations,
  comparisonCards: [],
  questions: [],
  repullHits: [],
  blockedRowKeys: [],
  causalityConflicts: [],
});

describe('다시 연 문서의 KAERS 복사 전 경고 (현재 본문·의견·등급 기준 재검증)', () => {
  test('reviewVerification이 없어도 현재 opinion의 미발견 수치를 경고한다', () => {
    const cur = makeCaseDoc({ opinion: 'ALT 512 U/L로 상승했다.' });
    expect(kaersCopyWarnings(cur)).toContain(
      '검토의견에 원문 대조가 필요한 수치가 있습니다(ALT 512u/l)',
    );
  });

  test('reviewVerification이 없어도 현재 detail의 미발견 수치를 경고한다', () => {
    const cur = makeCaseDoc({ detail: '합성약 A 투여 후 ALT 713 U/L로 상승했다.' });
    expect(kaersCopyWarnings(cur)).toContain(
      '상세내용에 원문 대조가 필요한 수치가 있습니다(ALT 713u/l)',
    );
  });

  test('detail이 rawEmr과 같으면 상세내용 수치 경고를 띄우지 않는다', () => {
    const cur = makeCaseDoc({
      rawEmr: '2026-12-01 합성약 A 10mg 투여. ANC 420/µL.',
      detail: '2026-12-01 합성약 A 10mg 투여. ANC 420/µL.',
    });
    expect(kaersCopyWarnings(cur).some((msg) => msg.includes('상세내용'))).toBe(false);
  });

  test('과거 reviewVerification에 남은 보류·미적용·수정 완료 오류는 경고하지 않는다', () => {
    const stale = makeStaleSummary('case_reopened', [
      {
        code: 'V3',
        severity: 'error',
        message: '모순',
        details: { kind: 'opinion', analyte: 'ANC', value: '210/ul', reason: 'contradiction' },
      },
      {
        code: 'V3',
        severity: 'warning',
        message: '미발견',
        details: { kind: 'opinion', analyte: 'ALT', value: '512u/l', reason: 'missing_evidence' },
      },
      {
        code: 'V3',
        severity: 'error',
        message: '상세 미발견',
        details: { kind: 'detail', analyte: 'ALT', value: '713u/l', reason: 'missing_evidence' },
      },
    ]);
    const fixed = makeCaseDoc({
      opinion: 'ANC 420/µL 확인.',
      detail: '2026-12-01 합성약 A 10mg 투여. ANC 420/µL.',
      pendingProposals: [
        {
          id: 'p_detail',
          kind: 'detail',
          label: '본문 정리 제안',
          summary: 'ALT 713 U/L 상승',
          payload: { revisedDetail: '합성약 A 투여 후 ALT 713 U/L 상승.' },
          applied: false,
        },
      ],
    });
    const warnings = kaersCopyWarnings(fixed, stale);
    expect(warnings.some((msg) => msg.includes('원문 대조가 필요한 수치'))).toBe(false);
  });

  test('reviewVerification이 null이어도 현재 등급의 V5 치명 모순(Certain·시간 역전)을 경고한다', () => {
    const base = makeCaseDoc();
    const badCertain = makeCaseDoc({
      evalSummary: { ...base.evalSummary, who: 'Certain (확실함)' },
    });
    expect(kaersCopyWarnings(badCertain, null)).toContain('V5 치명 검증 오류가 남아 있습니다');

    const timeReversal = makeCaseDoc({
      suspectRows: [makeSuspect({ startDate: '2026-12-05' })],
      adrRows: [makeAdr({ startDate: '2026-12-02' })],
      evalSummary: { ...base.evalSummary, who: 'Probable (상당히 확실함)' },
    });
    expect(kaersCopyWarnings(timeReversal, null)).toContain('V5 치명 검증 오류가 남아 있습니다');
  });

  test('재투여 양성·단일 쌍 특이검사 잠금·Unlikely 수정 완료 시 V5 경고를 띄우지 않는다', () => {
    const base = makeCaseDoc();
    const validRechallenge = makeCaseDoc({
      suspectRows: [makeSuspect({ rechallenge: '재투여함 - 이상사례 재발' })],
      evalSummary: { ...base.evalSummary, who: 'Certain (확실함)' },
    });
    expect(kaersCopyWarnings(validRechallenge, null)).not.toContain('V5 치명 검증 오류가 남아 있습니다');

    const validLockedTest = makeCaseDoc({
      evalSummary: {
        ...base.evalSummary,
        who: 'Certain (확실함)',
        korItems: [
          { label: '8. 특이적인 검사', state: 'ok', score: 3, note: '잠금', locked: true },
        ],
      },
    });
    expect(kaersCopyWarnings(validLockedTest, null)).not.toContain('V5 치명 검증 오류가 남아 있습니다');

    const staleV5 = makeStaleSummary('case_reopened', [
      { code: 'V5', severity: 'error', message: '이전 시간 역전 오류' },
    ]);
    const fixedUnlikely = makeCaseDoc({
      suspectRows: [makeSuspect({ startDate: '2026-12-05' })],
      adrRows: [makeAdr({ startDate: '2026-12-02' })],
      evalSummary: { ...base.evalSummary, who: 'Unlikely (가능성 적음)' },
    });
    expect(kaersCopyWarnings(fixedUnlikely, staleV5)).not.toContain('V5 치명 검증 오류가 남아 있습니다');
  });

  test('원문에 없는 날짜가 검토의견에 있으면 날짜 확인 경고를 표시한다', () => {
    const cur = makeCaseDoc({ opinion: '2026-12-25 발진이 발생했다.' });
    expect(kaersCopyWarnings(cur)).toContain(
      '검토의견에 원문 대조가 필요한 수치가 있습니다(2026-12-25)',
    );
  });

  test('KaersTabPanel은 다시 연 문서(reviewVerification=null)에서도 복사 전 확인 배너를 렌더링한다', () => {
    const base = makeCaseDoc();
    const reopened = makeCaseDoc({
      detail: '합성약 A 투여 후 ALT 713 U/L로 상승했다.',
      opinion: 'ALT 512 U/L로 상승했다.',
      evalSummary: { ...base.evalSummary, who: 'Certain (확실함)' },
    });
    render(
      <KaersTabPanel
        curCase={reopened}
        audit={auditKaersCompleteness(reopened)}
        reviewVerification={null}
        onCopyText={vi.fn()}
      />,
    );
    expect(screen.getByText(/검토의견에 원문 대조가 필요한 수치가 있습니다\(ALT 512u\/l\)/)).toBeInTheDocument();
    expect(screen.getByText(/상세내용에 원문 대조가 필요한 수치가 있습니다\(ALT 713u\/l\)/)).toBeInTheDocument();
    expect(screen.getByText(/V5 치명 검증 오류가 남아 있습니다/)).toBeInTheDocument();
  });
});
