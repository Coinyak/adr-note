import { describe, expect, test } from 'vitest';
import { createBlankCase, DEFAULT_REPORT_CONFIG } from '../data/seedCases';
import { applyStructuredProposal } from '../domain/adrUpdate';
import { applyA4WritingDraft } from '../utils/a4Writing';
import { classifyDetailSource, needsDetailDistill, withDistilledDetail } from '../utils/detailDistill';
import { buildReportSystemPrompt } from '../utils/chatPrompt';
import { parseSavedCases } from '../workspace/workspaceBootstrap';
import type { AdrCase } from '../types/adr';

describe('사용자 작성·승인 상세내용 보호 생명주기 (4B)', () => {
  test('초안 적용본은 저장·재열기 후 첫 리뷰에서도 자동 정리 대상으로 잡히지 않는다', () => {
    const rawSource = '외래경과 작성과: 내과\nS] 2026-04-01 합성약 가 투여 후 발진\n작성자: 합성';
    const initial: AdrCase = { ...createBlankCase(), id: 'synth_draft_lc', isBlank: false, detail: rawSource, rawEmr: '' };
    expect(needsDetailDistill(initial)).toBe(true);

    const drafted = applyA4WritingDraft(initial, '2026-04-01 합성약 가 복용\n2026-04-03 발진 발생\n2026-04-04 중단 후 호전');
    expect(drafted.rawEmrLocked).toBe(true);
    expect(drafted.detailDistilledOnce).toBe(true);
    expect(drafted.rawEmr).toBe(rawSource);
    expect(needsDetailDistill(drafted)).toBe(false);

    const [reopened] = parseSavedCases([JSON.stringify(drafted)], DEFAULT_REPORT_CONFIG);
    expect(needsDetailDistill(reopened)).toBe(false);
    expect(reopened.rawEmr).toBe(rawSource);
    expect(reopened.rawEmrLocked).toBe(true);
    expect(reopened.detailDistilledOnce).toBe(true);
  });

  test('날짜·시각·검사표·약어가 많은 약사 작성본은 미정리 원시 EMR로 오판하지 않는다', () => {
    const timeline = '1/2 11:00 합성약 가 투여 중단 후\n1/3 12:00 발진 호전.';
    const labTable = '검사명 참고치\nAST: 120 U/L\nALT: 95 U/L\nBP 120/80\n합성약 가 100mg bid';
    const prose = '68세 여성이 합성약 가 100mg bid 복용 후 발진이 발생하여 중단 후 호전되었다. BP 120/80, AST: 45 U/L.';

    for (const detail of [timeline, labTable, prose]) {
      const c: AdrCase = { ...createBlankCase(), id: 'synth_style', isBlank: false, detail, rawEmr: '' };
      expect(classifyDetailSource(c), detail).toBe('user_prose');
      expect(needsDetailDistill(c), detail).toBe(false);
    }
  });

  test('명백한 미정리 원시 EMR은 최초 1회 정리가 유지되고, 정리 후 재리뷰에서는 보호된다', () => {
    const raw: AdrCase = {
      ...createBlankCase(),
      id: 'synth_raw_once',
      isBlank: false,
      detail: '외래경과 작성과: 내과 (2026-03-12)\nS] 합성약 가 복용 후 발진\n작성자: 합성',
      rawEmr: '',
    };
    expect(classifyDetailSource(raw)).toBe('raw_emr');
    expect(needsDetailDistill(raw)).toBe(true);

    const distilled = withDistilledDetail(raw, raw, '합성약 가 복용 후 발진이 발생하여 중단하였다.');
    expect(needsDetailDistill(distilled)).toBe(false);

    const reviewPrompt = buildReportSystemPrompt({
      history: '',
      scope: 'review',
      reportConfig: DEFAULT_REPORT_CONFIG,
      userRefs: [],
      pathBCases: [],
      curCase: distilled,
    });
    expect(reviewPrompt).toContain('이전 요약·결론을 별도 독립 근거로 중복 계산하지 말고');
  });

  test('revisedDetail 제안 적용 시 rawEmr를 잠그고 보존해 이후 첫 리뷰에서 덮어쓰지 않는다', () => {
    const original: AdrCase = {
      ...createBlankCase(),
      id: 'synth_proposal_detail',
      isBlank: false,
      detail: '외래경과 작성과: 내과\nS] 합성약 가 발진\n작성자: 합성',
      rawEmr: '',
    };
    const applied = applyStructuredProposal(original, {
      id: 'sp1',
      kind: 'detail',
      label: '본문 정리',
      summary: '정리본',
      payload: { revisedDetail: '합성약 가 복용 후 발진 발생.' },
      applied: false,
    });
    expect(applied.rawEmr).toBe(original.detail);
    expect(applied.rawEmrLocked).toBe(true);
    expect(applied.detailDistilledOnce).toBe(true);
    expect(needsDetailDistill(applied)).toBe(false);
  });

  test('출처가 불분명한 경우(originalDetail !== detail)에도 자동 덮어쓰기를 하지 않는다', () => {
    const ambiguous: AdrCase = {
      ...createBlankCase(),
      id: 'synth_ambiguous_origin',
      isBlank: false,
      rawEmr: '',
      originalDetail: '원본 텍스트',
      detail: '외래경과 작성과: 내과\nS] 사용자가 수정한 본문',
    };
    expect(needsDetailDistill(ambiguous)).toBe(false);
  });

  test('P1-1: 연도+시각, 대괄호 날짜, 주진단 단독 표식으로 작성된 약사 본문을 원시 EMR로 오판하지 않는다', () => {
    const datedTime = '2026-04-01 09:00 합성약 A 투여\n2026-04-03 발진 발생\n2026-04-04 중단 후 호전';
    const bracketed = '[2026-04-01] 합성약 A 복용 후 발진 발생.';
    const dxOnly = '주진단: 고혈압\n합성약 A 복용 후 발진 발생.';
    for (const detail of [datedTime, bracketed, dxOnly]) {
      const c: AdrCase = { ...createBlankCase(), id: 'synth_fp', isBlank: false, rawEmr: '', detail };
      expect(classifyDetailSource(c), detail).toBe('user_prose');
      expect(needsDetailDistill(c), detail).toBe(false);
    }
  });
});
