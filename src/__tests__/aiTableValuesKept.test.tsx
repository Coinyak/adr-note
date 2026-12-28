import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { runReview } from '../../evals/seriousness/harness';
import { A4AdrTable } from '../components/a4/A4AdrTable';
import { A4ConcomTable } from '../components/a4/A4ConcomTable';
import { A4SuspectTable } from '../components/a4/A4SuspectTable';
import { PairEvalListItem } from '../components/PairEvalListItem';
import { KaersTabPanel } from '../components/rightpanel/KaersTabPanel';
import { deriveSaeStatus } from '../constants/ctcaeGuideline';
import { KAERS_SAE_OPTS } from '../constants/kaers';
import { createBlankCase, DEFAULT_REPORT_CONFIG } from '../data/seedCases';
import { getDerivedSeverityRank } from '../domain/adrUpdate';
import { isPositiveRecoveryOutcome } from '../domain/causalityScoring';
import { deriveDechallengeImproved, parseOutcomeState } from '../domain/dechallengeFacts';
import { buildDefaultSaeItems, reconcileAdrSeverity, severityRecordNotices } from '../domain/severityInference';
import { deriveClinicalFactsForPair, deriveHasStopped, deriveRechallengeRecurred } from '../domain/temporalFacts';
import { verifyParity } from '../domain/verification/parityGuard';
import type { AdrCase } from '../types/adr';
import { auditKaersCompleteness } from '../utils/kaersAudit';
import { parseSavedCases } from '../workspace/workspaceBootstrap';
import { buildKaersReportText, kaersCopyWarnings } from '../workspace/kaersReportText';

/** AI가 선택지 밖의 문구로 답해도 지우지 않는다. 아래 입력은 모두 합성이며 AI 호출 없이 실제 리뷰 경로를 지난다. */
const SOURCE = '2026-03-01 합성약 A 50mg 1일 2회 시작. 2026-03-04 전신 발진 발생하여 합성약 A 중단함. 2026-03-08 발진 호전.';
const WORDS = { sae: '중대 (생명위험)', outcome: '완전 회복', action: '투약 중지', rechallenge: '재투여 후 재발함' };
const answer = (patch: Partial<typeof WORDS> = {}) => {
  const words = { ...WORDS, ...patch };
  return {
    opinion: '합성약 A 투여 후 발진이 발생하였다.',
    adrRows: [{ term: '발진', startDate: '2026-03-04', outcome: words.outcome, sae: words.sae, action: '' }],
    suspectRows: [{ drug: '합성약 A', dose: '50mg', startDate: '2026-03-01', endDate: '2026-03-04', action: words.action, rechallenge: words.rechallenge }],
    concomRows: [{ drug: '합성약 B', action: words.action }],
  };
};

async function review(reply: object, table: Partial<AdrCase> = {}) {
  const working = { ...createBlankCase(), id: 'kept', isBlank: false, detail: SOURCE, rawEmr: SOURCE, ...table } as AdrCase;
  const result = await runReview(working, async () => `\`\`\`adr-update\n${JSON.stringify(reply)}\n\`\`\``);
  return result!;
}
const cells = (c: AdrCase) => ({
  sae: c.adrRows[0].sae, outcome: c.adrRows[0].outcome, action: c.suspectRows[0].action, rechallenge: c.suspectRows[0].rechallenge,
});

afterEach(cleanup);

describe('AI가 선택지 밖의 문구로 쓴 값', () => {
  test('표에 AI의 문구 그대로 남고 빈칸이나 모름이 되지 않는다', async () => {
    const { final, violations } = await review(answer());
    expect(cells(final)).toEqual(WORDS);
    expect(final.concomRows[0].action).toBe(WORDS.action);
    expect(violations.map((item) => item.message).join()).not.toContain('중대성("');
  });

  test.each(['중대 (입원 또는 입원기간 연장)', '중대 (생명위험)'])('중대성 "%s"는 모든 곳에서 중대다', async (sae) => {
    const { final } = await review(answer({ sae }));
    expect(final.adrRows[0].sae).toBe(sae);
    expect(deriveSaeStatus(final.adrRows)).toBe('serious');
    expect(getDerivedSeverityRank(final)).toBeGreaterThanOrEqual(3);
    expect(buildDefaultSaeItems(final).some((item) => item.state === 'ok')).toBe(true);
    expect(deriveClinicalFactsForPair(final, final.adrRows[0], final.suspectRows[0]).saeMedicallyImportant).toBe(true);
    expect(final.evalSummary.ctcae).toContain('중대성');
    expect(kaersCopyWarnings(final).join()).not.toContain('SAE(중대성) 미확인');
  });

  test('남긴 조치는 중단으로도 지속으로도 세지 않는다', () => {
    for (const action of ['투약 중지', '계속 투여함', '투여중지 안 함']) {
      expect(deriveHasStopped(action, SOURCE), action).toBe(false);
    }
    expect(deriveDechallengeImproved(deriveHasStopped('투약 중지', SOURCE), '회복됨', SOURCE, '발진')).toBeNull();
  });

  test('남긴 결과는 회복으로도 사망으로도 세지 않고, 남긴 재투여 여부는 재발로 세지 않는다', () => {
    for (const outcome of ['완전 회복', '사망하지 않음', '회복 여부 불명']) {
      expect(parseOutcomeState(outcome), outcome).toBeNull();
      expect(verifyParity({
        opinion: '발진은 회복됨.', adrRows: [{ term: '발진', outcome, sae: '비중대' }],
      }).violations, outcome).toEqual([]);
    }
    expect(deriveRechallengeRecurred(WORDS.rechallenge)).toBeNull();
  });

  test('복사 문구에는 AI의 표현이 실리고 안내 한 줄이 해당 칸을 알려 준다', async () => {
    const { final } = await review(answer());
    const text = JSON.stringify(buildKaersReportText(final));
    for (const word of Object.values(WORDS)) expect(text).toContain(word);
    const lines = kaersCopyWarnings(final).filter((line) => line.includes('KAERS 선택지'));
    expect(lines).toHaveLength(1);
    for (const cell of ['발진 중대성', '발진 회복여부', '합성약 A 투여 조치', '합성약 A 재투여 여부', '합성약 B 투여 조치']) expect(lines[0]).toContain(cell);
    const official = await review(answer({ sae: '중대 (생명위협)', outcome: '회복됨', action: '투여중지', rechallenge: '모름' }));
    expect(kaersCopyWarnings(official.final).join()).not.toContain('KAERS 선택지');
  });

  test('표 밖 AI 평가와 선택지 밖 중대성 문구를 함께 복사하고 각 확인 사유를 표시한다', async () => {
    const sae = '중대 (추가 확인 필요)';
    const who = 'Certain (확실함)';
    const { final } = await review({
      ...answer({ sae, outcome: '회복됨', action: '투여중지', rechallenge: '모름' }),
      causality: { pairs: [{ term: '간수치 상승', drug: '합성약 A', who, kor: '99점 (Certain)' }] },
    });
    const text = buildKaersReportText(final).allText;
    expect(text).toContain(`중대성:${sae}`);
    expect(text).toContain(`- 합성약 A — 간수치 상승: WHO-UMC ${who}`);
    const warnings = kaersCopyWarnings(final).join('\n');
    expect(warnings).toContain('KAERS 선택지 밖 문구 유지(발진 중대성)');
    expect(warnings).toContain('척도·표 확인이 필요한 쌍이 있습니다(간수치 상승:');
    expect(warnings).not.toContain('SAE(중대성) 미확인');
  });

  test('선택지 밖 문구는 한 번 안내하고 그대로 전체 복사한다', async () => {
    const { final } = await review(answer({ outcome: '회복됨', action: '투여중지', rechallenge: '모름' }));
    const row = final.adrRows[0];
    const doc = { ...final, adrRows: [row, { ...row, endDate: '2026-03-08' }] };
    const onCopyText = vi.fn();
    render(<KaersTabPanel curCase={doc} audit={auditKaersCompleteness(doc)} onCopyText={onCopyText} />);
    const notice = 'KAERS 선택지 밖 문구 유지(발진 중대성)';
    expect(screen.getAllByText(notice)).toHaveLength(1);
    fireEvent.click(screen.getByRole('button', { name: '전체 복사' }));
    expect(onCopyText).toHaveBeenCalledExactlyOnceWith(expect.stringContaining(`중대성:${WORDS.sae}`), expect.any(String));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    expect(screen.getAllByText(notice)).toHaveLength(1);
  });

  test('평가자가 고른 선택지는 다시 리뷰해도 AI의 선택지 밖 문구로 바뀌지 않는다', async () => {
    const first = await review(answer());
    const chosen = { sae: '중대 (입원/연장)', outcome: '회복중', action: '용량감소', rechallenge: '재투여함 - 재발 안됨' };
    const table: Partial<AdrCase> = {
      adrRows: [{ ...first.final.adrRows[0], sae: chosen.sae, outcome: chosen.outcome }],
      suspectRows: [{ ...first.final.suspectRows[0], action: chosen.action, rechallenge: chosen.rechallenge }],
      concomRows: first.final.concomRows,
    };
    const second = await review({ ...answer(), clearedCells: [{ table: 'suspectRows', row: '합성약 A', field: 'action' }] }, table);
    expect(cells(second.final)).toEqual(chosen);
  });

  test.each([
    ['비중대', '중대 (생명위험)', '중대 (생명위험)'],
    ['', '중대 (생명위험)', '중대 (생명위험)'],
    ['경미', '중대 (생명위험)', '중대 (생명위험)'],
    ['비중대', '중대 (생명위협)', '중대 (생명위협)'],
    ['중대 (입원/연장)', '중대 (생명위험)', '중대 (입원/연장)'],
    ['중대 (입원/연장)', '중대 아님', '중대 (입원/연장)'],
    ['중대 (생명위험)', '미상', '중대 (생명위험)'],
    ['비중대', '경미', '비중대'],
  ])('다시 리뷰: 표의 중대성 "%s", AI "%s" → "%s"', async (before, ai, after) => {
    const first = await review(answer());
    const { final } = await review(answer({ sae: ai }), { adrRows: [{ ...first.final.adrRows[0], sae: before }] });
    expect(final.adrRows[0].sae).toBe(after);
  });

  test.each(['알 수 없음', '모름'])('다시 리뷰: 표의 "%s"는 AI가 새로 쓴 문구를 지우지 않는다', async (unknown) => {
    const words = { outcome: '거의 다 나음', action: '투약 안 함', rechallenge: '시도 안 해봄' };
    const first = await review(answer());
    const { final } = await review(answer(words), {
      adrRows: [{ ...first.final.adrRows[0], outcome: '알 수 없음' }],
      suspectRows: [{ ...first.final.suspectRows[0], action: '알 수 없음', rechallenge: unknown }],
    });
    expect(cells(final)).toMatchObject(words);
  });

  test('다시 리뷰: 평가자가 고른 투여중지는 AI의 선택지 밖 문구에 가려지지 않는다', async () => {
    const first = await review(answer());
    const { final } = await review(answer({ action: '투약 안 함' }), { suspectRows: [{ ...first.final.suspectRows[0], action: '투여중지' }] });
    expect(final.suspectRows[0].action).toBe('투여중지');
  });

  test.each(['중대 (사망 아님)', '중대 (입원하지 않음)', '중대 (생명위험)', '중대 (사망) 아님', '중대(생명에 지장 없음)', '중대 (재입원 없이 귀가', '중대 （장애는 남지 않음）', '중대 (선천 이상 배제)'])(
    '선택지 밖의 "%s"는 중대라는 것만 알리고 세부 기준을 만들지 않는다', (sae) => {
      const c = { ...createBlankCase(), severityRank: 1, adrRows: [{ term: '발진', sae }] } as AdrCase;
      expect(deriveSaeStatus(c.adrRows)).toBe('serious');
      expect(getDerivedSeverityRank(c)).toBe(3);
      expect(buildDefaultSaeItems(c).slice(0, 4).map((item) => item.state)).toEqual(['no', 'no', 'no', 'no']);
      const facts = deriveClinicalFactsForPair(c, { term: '발진', startDate: '', sae, outcome: '' });
      expect([facts.saeHospitalization, facts.saeMedicallyImportant]).toEqual([false, true]);
    },
  );

  test.each([
    ['중대 (사망)', 4, 0], ['사망', 4, 0], ['중대 (생명을 위협함)', 4, 0], ['중대 (입원/연장)', 3, 1], ['입원', 3, 1],
    ['중대 (장애/기능저하)', 3, 2], ['중대 (선천성 기형)', 3, 3],
  ] as const)('선택지·별칭 "%s"는 해당 기준을 채운다', (sae, rank, criterion) => {
    const c = { ...createBlankCase(), severityRank: 1, adrRows: [{ term: '발진', sae }] } as AdrCase;
    expect(getDerivedSeverityRank(c)).toBe(rank);
    expect(buildDefaultSaeItems(c)[criterion].state).toBe('ok');
  });

  test.each(['회복하지 않음', '회복 못함', '회복(되지 않음)', '회복 아님', '아직 덜 회복', '호전 기미 안 보임', 'not resolved', '회복됨?', '정상화 실패'])(
    '선택지 밖의 결과 "%s"는 회복으로 세지 않는다', (outcome) => {
      expect(isPositiveRecoveryOutcome(outcome)).toBe(false);
    },
  );

  test.each(['회복됨', '회복중', '회복', '호전됨', '호전 중', '회복 중', '회복되었으나 후유증 남음'])('선택지·별칭 결과 "%s"는 회복이다', (outcome) => {
    expect(isPositiveRecoveryOutcome(outcome)).toBe(true);
  });

  test.each(['회복되지 않음', '회복 안됨', '호전 안됨', '회복안됨', '사망', '알 수 없음', ''])('"%s"는 회복이 아니다', (outcome) => {
    expect(isPositiveRecoveryOutcome(outcome)).toBe(false);
  });

  test.each(['중대 아님', '경미', '미상'])('"%s"는 빈칸처럼 미평가라 ANC 500 미만이면 중대로 올리고 안내 대상이다', (sae) => {
    const c = { ...createBlankCase(), detail: '호중구감소. ANC 320/µL로 역격리함.', adrRows: [{ term: '호중구감소', sae }] } as AdrCase;
    expect(reconcileAdrSeverity(c).adrRows[0].sae).toBe('중대 (의학적으로 중요)');
    expect(severityRecordNotices(c)).toHaveLength(1);
  });

  test('저장하고 다시 열어도 문구가 그대로다', async () => {
    const { final } = await review(answer());
    const [reopened] = parseSavedCases([JSON.stringify(final)], DEFAULT_REPORT_CONFIG);
    expect(cells(reopened)).toEqual(WORDS);
  });

  test('선택 칸은 AI의 문구를 고른 상태로 보여 주고 선택지를 고르면 바뀐다', async () => {
    const { final } = await review(answer());
    let latest = final;
    function Tables() {
      const [curCase, setCase] = useState(final);
      latest = curCase;
      const onUpdateCase = (update: (prev: AdrCase) => AdrCase) => setCase(update);
      return (
        <>
          <A4AdrTable curCase={curCase} onUpdateCase={onUpdateCase} pairEvals={[]} expandedAdrEval={null} setExpandedAdrEval={() => {}} />
          <A4SuspectTable curCase={curCase} onUpdateCase={onUpdateCase} />
          <A4ConcomTable curCase={curCase} onUpdateCase={onUpdateCase} />
        </>
      );
    }
    render(<Tables />);
    const select = (name: string) => screen.getByRole('combobox', { name }) as HTMLSelectElement;
    expect(select('이상반응 중대성 1').value).toBe(WORDS.sae);
    expect(select('이상반응 회복여부 1').value).toBe(WORDS.outcome);
    expect(select('의심약 투여 조치 1').value).toBe(WORDS.action);
    expect(select('의심약 재투여 여부 1').value).toBe(WORDS.rechallenge);
    expect(select('병용약 투여 조치 1').value).toBe(WORDS.action);
    fireEvent.change(select('이상반응 중대성 1'), { target: { value: '중대 (생명위협)' } });
    expect(latest.adrRows[0].sae).toBe('중대 (생명위협)');
    expect([...select('이상반응 중대성 1').options].map((option) => option.value)).not.toContain(WORDS.sae);
  });
});

describe('중대성 상태', () => {
  const official: Array<[string, 'serious' | 'non-serious']> = [
    ['비중대', 'non-serious'], ['중대 (입원/연장)', 'serious'], ['중대 (의학적으로 중요)', 'serious'], ['중대 (생명위협)', 'serious'],
    ['중대 (사망)', 'serious'], ['중대 (장애/기능저하)', 'serious'], ['중대 (선천적 기형)', 'serious'],
  ];
  test('공식 선택지를 빠짐없이 적었다', () => {
    expect(official.map(([value]) => value).sort()).toEqual([...KAERS_SAE_OPTS].sort());
  });
  test.each([
    ['비중대 아님', '비중대 아님', false],
    ['non-serious unknown', 'non-serious unknown', false],
    ['입원하지 않음', '입원하지 않음', false],
    ['미상', '미상', false],
    ['중대 (생명위험)', '중대 (생명위험)', true],
    ['중대 (생명위협)', '중대 (생명위협)', true],
    ['비중대', '비중대', false],
    ['   ', '-', false],
  ])('접힌 평가의 중대성 칩 "%s"는 "%s"로 보인다', (sae, label, serious) => {
    render(<PairEvalListItem
      pe={{ id: 'synthetic', term: '발진', drug: '합성약 A', who: '미평가', kor: '미평가', naranjo: '미평가', ctcae: '미평가', sae, outcome: '' }}
      origIdx={0}
      isOpen={false}
      tools={{ who: false, kor: false, naranjo: false, ctcae: false }}
      onToggle={() => {}}
    />);
    expect(screen.getByText(label).classList.contains('serious')).toBe(serious);
  });

  test.each([
    ...official,
    ['중대', 'serious'], ['입원', 'serious'], ['생명을 위협함', 'serious'],
    ['중대 (생명위험)', 'serious'], ['중대(생명위험)', 'serious'], ['중대（생명위험）', 'serious'], ['중대 （생명위험）', 'serious'], ['중대 (입원 또는 입원기간 연장)', 'serious'],
    ['비 중대', 'non-serious'],
    ['중대 아님', 'unconfirmed'], ['중대 - 중환자실 치료', 'unconfirmed'], ['비중대 (입원 없음)', 'unconfirmed'], ['비중대 아님', 'unconfirmed'],
    ['', 'unconfirmed'], ['   ', 'unconfirmed'], ['미상', 'unconfirmed'], ['경미', 'unconfirmed'], ['입원하지 않음', 'unconfirmed'],
    ['사망 아님', 'unconfirmed'], ['중대하지 않음', 'unconfirmed'], ['중대성 확인 필요', 'unconfirmed'],
  ])('"%s" → %s', (sae, expected) => {
    expect(deriveSaeStatus([{ sae }])).toBe(expected);
    const rank = getDerivedSeverityRank({ ...createBlankCase(), severityRank: 1, adrRows: [{ term: '발진', sae }] } as AdrCase);
    expect(rank >= 3).toBe(expected === 'serious');
  });
});
