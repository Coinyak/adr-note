import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { App } from '../App';
import { EvaluationModal } from '../components/modals/EvaluationModal';
import { WHO_OFFICIAL_CATS } from '../constants/kaers';
import { createBlankCase } from '../data/seedCases';
import * as tauriAi from '../services/tauri/ai';
import type { AdrCase, AdrRow, ConcomRow, PairEval, SuspectRow } from '../types/adr';
import { loadSamplesAndOpenFirstFromHome } from './support/workspaceTestHarness';
import { applyEvalSummaryPatch, choosePairWho } from '../workspace/whoChoice';

afterEach(() => { cleanup(); vi.restoreAllMocks(); window.localStorage.clear(); });

const PROBABLE = 'Probable (상당히 확실함)';
const POSSIBLE = 'Possible (가능함)';
const CERTAIN = 'Certain (확실함)';

const adr = (over: Partial<AdrRow> = {}): AdrRow => ({ term: '합성발진', meddra: '', startDate: '2026-09-03', endDate: '', timeNote: '', outcome: '회복됨', sae: '비중대', action: '', ...over });
const drug = (over: Partial<SuspectRow> = {}): SuspectRow => ({ drug: '합성약 A', kpicQuery: '', dose: '1', doseNote: '10mg', freq: '1', interval: '1', startDate: '2026-09-01', endDate: '', indication: '', meddraCode: '', action: '용량변경없음', rechallenge: '재투여하지 않음', lot: '', ...over });
const concom = (name: string): ConcomRow => ({ drug: name, kpicQuery: '', dose: '', doseNote: '', freq: '', interval: '', startDate: '', endDate: '', indication: '', meddraCode: '', action: '', note: '' });
const pair = (drugName: string, who: string): PairEval => ({ id: drugName, term: '합성발진', drug: drugName, who, kor: '', naranjo: '', ctcae: '', sae: '비중대', outcome: '회복됨' });

const doc = (who: string, over: Partial<AdrCase> = {}): AdrCase => {
  const base = createBlankCase();
  return { ...base, id: 'who_facts_synth', isBlank: false, adrRows: [adr()], suspectRows: [drug()], ...over, evalSummary: { ...base.evalSummary, who, ...over.evalSummary } };
};

let latest: AdrCase;
function Harness({ initial }: { initial: AdrCase }) {
  const [current, setCurrent] = useState(initial);
  latest = current;
  return (
    <EvaluationModal
      curCase={current}
      evalTab="who"
      setEvalTab={() => {}}
      onUpdateEvalSummary={(patch) => setCurrent((c) => applyEvalSummaryPatch(c, patch))}
      onToast={() => {}}
      onClose={() => {}}
    />
  );
}

const badge = (cat: string, n: number) => screen.getByRole('button', { name: `${cat} 기준 ${n} 판정` });
const note = (cat: string, n: number) => screen.getByLabelText(`${cat} 기준 ${n} 근거`) as HTMLTextAreaElement;
const selectWho = (who: string) => fireEvent.change(screen.getByLabelText('WHO-UMC 수동 등급'), { target: { value: who } });
const facts = () => screen.getByTestId('written-table-facts');
const withPairs = (pairEvals: PairEval[], extra: Partial<AdrCase['evalSummary']> = {}) => ({ ...createBlankCase().evalSummary, who: PROBABLE, pairEvals, ...extra });

function expectAllUnmarked() {
  for (const cat of WHO_OFFICIAL_CATS) {
    cat.items.forEach((_, idx) => {
      expect(badge(cat.key, idx + 1)).toHaveTextContent('—');
      expect(note(cat.key, idx + 1).value).toBe('');
    });
  }
}

describe('WHO-UMC 기준표는 등급에서 근거를 만들지 않는다', () => {
  test('중단하지 않은 약이 Probable이어도 표시와 사유가 비어 있고, 표에 적힌 조치를 따로 보여 준다', () => {
    render(<Harness initial={doc(PROBABLE)} />);
    expectAllUnmarked();
    expect(facts()).toHaveTextContent('표에 적힌 내용');
    expect(facts()).toHaveTextContent('용량변경없음');
    expect(facts()).toHaveTextContent('1 (10mg)');
    expect(facts()).toHaveTextContent('회복됨');
  });

  test('칸이 비어 있으면 항목도 문장도 만들지 않는다', () => {
    render(<Harness initial={doc(PROBABLE, { adrRows: [adr({ startDate: '', outcome: '' })], suspectRows: [drug({ dose: '', doseNote: '', startDate: '', action: '', rechallenge: '' })] })} />);
    expectAllUnmarked();
    expect(facts()).toHaveTextContent('합성약 A');
    for (const label of ['발현일', '경과', '용량', '투여 시작일', '투여 종료일', '투여 조치', '재투여', '병용약']) {
      expect(within(facts()).queryByText(label)).toBeNull();
    }
    expect(facts()).not.toHaveTextContent('호전');
  });

  test.each([false, true])('의심약이 둘이면 행 순서와 관계없이 대표 쌍의 값을 보여 준다 (역순 %s)', (reversed) => {
    const rows = [drug(), drug({ drug: '합성약 B', action: '투여중지' })];
    const pairs = [pair('합성약 A', POSSIBLE), pair('합성약 B', PROBABLE)];
    render(<Harness initial={doc(PROBABLE, {
      suspectRows: reversed ? [...rows].reverse() : rows,
      concomRows: [concom('합성병용약 C')],
      evalSummary: withPairs(reversed ? [...pairs].reverse() : pairs),
    })} />);
    expect(facts()).toHaveTextContent('합성약 B');
    expect(facts()).toHaveTextContent('투여중지');
    expect(facts()).not.toHaveTextContent('합성약 A');
    expect(facts()).not.toHaveTextContent('용량변경없음');
    expect(facts()).toHaveTextContent('합성병용약 C');
  });

  test('대표 쌍을 정할 수 없으면 값을 붙이지 않고 쌍 이름만 나열한다', () => {
    render(<Harness initial={doc(PROBABLE, {
      suspectRows: [drug(), drug({ drug: '합성약 B', action: '투여중지' })],
      evalSummary: withPairs([pair('합성약 A', PROBABLE), pair('합성약 B', PROBABLE)]),
    })} />);
    expect(facts()).toHaveTextContent('여러 개');
    expect(facts()).toHaveTextContent('합성약 A — 합성발진');
    expect(facts()).toHaveTextContent('합성약 B — 합성발진');
    expect(facts()).not.toHaveTextContent('투여중지');
    expect(facts()).not.toHaveTextContent('용량변경없음');
  });

  test('쌍 평가가 없는데 의심약이 여럿이면 쌍을 지어내지 않고 이름을 따로 나열한다', () => {
    render(<Harness initial={doc('미평가', { suspectRows: [drug(), drug({ drug: '합성약 B', action: '투여중지' })] })} />);
    expect(facts()).toHaveTextContent('합성발진');
    expect(facts()).toHaveTextContent('합성약 A, 합성약 B');
    expect(facts()).not.toHaveTextContent('—');
    expect(facts()).not.toHaveTextContent('투여중지');
  });
});

describe('평가자가 적은 표시는 등급을 바꿔도 남는다', () => {
  test('선택 상자와 범주 버튼 모두 표시와 사유를 그대로 둔다', () => {
    render(<Harness initial={doc(PROBABLE)} />);
    fireEvent.click(badge('Probable', 1));
    fireEvent.change(note('Probable', 1), { target: { value: '합성 평가자 메모' } });
    selectWho(POSSIBLE);
    expect(badge('Probable', 1)).toHaveTextContent('✓');
    expect(note('Probable', 1).value).toBe('합성 평가자 메모');
    fireEvent.click(screen.getAllByRole('button', { name: '이 범주로 판정' })[0]);
    expect(latest.evalSummary.who).toBe(CERTAIN);
    expect(badge('Probable', 1)).toHaveTextContent('✓');
    expect(note('Probable', 1).value).toBe('합성 평가자 메모');
  });

  test('한 범주를 모두 체크하면 그 등급이 되고, 전에 다 채운 범주가 이후 등급을 되돌리지 않는다', () => {
    render(<Harness initial={doc(POSSIBLE)} />);
    [1, 2, 3, 4].forEach((n) => fireEvent.click(badge('Probable', n)));
    expect(latest.evalSummary.who).toBe(PROBABLE);
    selectWho(POSSIBLE);
    fireEvent.click(badge('Certain', 1));
    expect(latest.evalSummary.who).toBe(POSSIBLE);
  });

  test('저장된 표시는 그대로 보여 준다', () => {
    const whoChecks = { Probable: [{ state: 'ok' as const, note: '저장해 둔 합성 사유' }] };
    render(<Harness initial={doc(PROBABLE, { evalSummary: { ...createBlankCase().evalSummary, who: PROBABLE, whoChecks } })} />);
    expect(badge('Probable', 1)).toHaveTextContent('✓');
    expect(note('Probable', 1).value).toBe('저장해 둔 합성 사유');
    expect(latest.evalSummary.whoChecks).toBe(whoChecks);
  });

  test('쌍별 비교에서 등급을 고르거나 풀어도 표시를 지우지 않는다', () => {
    const whoChecks = { Possible: [{ state: 'no' as const, note: '합성 평가자 메모' }] };
    const current = doc(PROBABLE, { evalSummary: withPairs([pair('합성약 A', PROBABLE)], { whoChecks }) });
    const chosen = choosePairWho(current, '합성약 A', POSSIBLE);
    expect(chosen.evalSummary.who).toBe(POSSIBLE);
    expect(chosen.evalSummary.whoChecks).toEqual(whoChecks);
    expect(choosePairWho(chosen, '합성약 A', null).evalSummary.whoChecks).toEqual(whoChecks);
  });
});

describe('다시 계산할 때의 WHO 표시', { timeout: 20_000 }, () => {
  const ok = (reply: string) => ({ ok: true as const, data: { reply, providerUsed: 'ollama', modelUsed: 'synthetic-model', phiMasked: false } });
  const PARSED = ok('검토 완료\n```adr-update\n{"opinion":"합성 검토의견입니다."}\n```');
  const pane = () => within(document.getElementById('rightPane') as HTMLElement);
  const openWho = () => fireEvent.click(pane().getByRole('button', { name: /WHO-UMC 등급/ }));
  const close = () => fireEvent.click(within(screen.getByTestId('eval-checklist-modal')).getByRole('button', { name: '✕' }));

  async function markThenReview(reply: Awaited<ReturnType<typeof tauriAi.sendLlmChatSafe>>) {
    window.localStorage.setItem('adr_note_settings_v1', JSON.stringify({ onboardingDone: true }));
    const send = vi.spyOn(tauriAi, 'sendLlmChatSafe').mockResolvedValue(reply);
    await act(async () => { render(<App />); });
    loadSamplesAndOpenFirstFromHome();
    openWho();
    fireEvent.click(badge('Certain', 1));
    fireEvent.change(note('Certain', 1), { target: { value: '합성 평가자 메모' } });
    const marked = badge('Certain', 1).textContent;
    close();

    await act(async () => { fireEvent.change(pane().getByRole('combobox', { name: '평가 방식' }), { target: { value: 'strict' } }); });
    openWho();
    expect(note('Certain', 1).value).toBe('합성 평가자 메모');
    close();

    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '다시 리뷰' })); });
    await waitFor(() => expect(send).toHaveBeenCalled());
    await waitFor(() => expect(screen.queryByRole('button', { name: '작업 중단' })).not.toBeInTheDocument());
    openWho();
    return marked;
  }

  test.each([
    ['호출 실패', { ok: false as const, offlinePreview: false as const, error: '429 합성 제한' }],
    ['형식이 틀린 답', ok('표를 만들지 못했습니다.')],
  ])('%s이면 평가 방식 변경과 리뷰 뒤에도 표시와 사유가 남는다', async (_name, reply) => {
    const marked = await markThenReview(reply);
    expect(badge('Certain', 1).textContent).toBe(marked);
    expect(note('Certain', 1).value).toBe('합성 평가자 메모');
  });

  test('AI가 새로 리뷰하면 표시와 사유를 비운다', async () => {
    await markThenReview(PARSED);
    expect(note('Certain', 1).value).not.toBe('합성 평가자 메모');
  });
});

describe('AI가 답한 한국형 문항 근거를 WHO-UMC 기준표에 연결한다 (#238)', () => {
  const aiKor = () => [
    { label: '1. 시간적 선후관계', state: 'ok' as const, score: 3, note: '투여 직후 발진 발생' },
    { label: '2. 감량 또는 중단', state: 'ok' as const, score: 3, note: '중단 후 호전됨' },
    { label: '3. 이상사례 과거력', state: 'na' as const, score: 0, note: '' },
    { label: '4. 병용약물', state: 'ok' as const, score: 2, note: '병용약 단독 설명 어려움' },
    { label: '5. 비약물요인', state: 'ok' as const, score: 1, note: '비약물 요인 없음' },
    { label: '6. 약물에 대해 알려진 정보', state: 'ok' as const, score: 3, note: '라벨에 기재됨' },
    { label: '7. 재투약', state: 'na' as const, score: 0, note: '' },
    { label: '8. 특이적인 검사', state: 'na' as const, score: 0, note: '' },
  ];

  test('저장된 수동 표시가 없으면 AI korItems의 1·2·4·5·7번 근거를 WHO 기준표에 보여 주고 미답변 문항은 —로 둔다', () => {
    render(<Harness initial={doc(PROBABLE, {
      evalSummary: withPairs([{ ...pair('합성약 A', PROBABLE), source: 'ai', aiKorItems: aiKor(), korItems: aiKor() }], { korItems: aiKor() }),
    })} />);
    expect(badge('Probable', 1)).toHaveTextContent('✓');
    expect(note('Probable', 1).value).toBe('투여 직후 발진 발생');
    expect(badge('Probable', 2)).toHaveTextContent('✓');
    expect(note('Probable', 2).value).toContain('병용약물: 병용약 단독 설명 어려움');
    expect(note('Probable', 2).value).toContain('비약물요인: 비약물 요인 없음');
    expect(badge('Probable', 3)).toHaveTextContent('✓');
    expect(note('Probable', 3).value).toBe('중단 후 호전됨');
    expect(badge('Probable', 4)).toHaveTextContent('—');
    expect(note('Probable', 4).value).toBe('');
    expect(badge('Unlikely', 1)).toHaveTextContent('✕');
    expect(badge('Unlikely', 2)).toHaveTextContent('✕');
    expect(badge('Possible', 2)).toHaveTextContent('✕');
    expect(badge('Possible', 3)).toHaveTextContent('✕');
    expect(badge('Certain', 4)).toHaveTextContent('—');
    expect(badge('Conditional', 1)).toHaveTextContent('—');
    expect(badge('Unassessable', 1)).toHaveTextContent('—');
  });

  test('병용약·비약물 중 하나라도 대체원인으로 답하면(no) 대체원인 배제 기준은 ✕, 가능 기준은 ✓로 보여 준다', () => {
    const korWithAlt = aiKor().map((item) => (
      item.label.startsWith('4.') ? { ...item, state: 'no' as const, score: -3, note: '병용약 단독 설명 가능' } : item
    ));
    render(<Harness initial={doc(POSSIBLE, {
      evalSummary: withPairs([{ ...pair('합성약 A', POSSIBLE), source: 'ai', aiKorItems: korWithAlt }]),
    })} />);
    expect(badge('Certain', 2)).toHaveTextContent('✕');
    expect(badge('Probable', 2)).toHaveTextContent('✕');
    expect(badge('Possible', 2)).toHaveTextContent('✓');
    expect(badge('Unlikely', 2)).toHaveTextContent('✓');
  });

  test('평가자가 누른 표시와 적은 사유는 AI 근거보다 우선한다', () => {
    const whoChecks = { Probable: [{ state: 'no' as const, note: '평가자 직접 메모' }] };
    render(<Harness initial={doc(PROBABLE, {
      evalSummary: withPairs([{ ...pair('합성약 A', PROBABLE), source: 'ai', aiKorItems: aiKor() }], { whoChecks }),
    })} />);
    expect(badge('Probable', 1)).toHaveTextContent('✕');
    expect(note('Probable', 1).value).toBe('평가자 직접 메모');
  });

  test('대표 쌍이 동점으로 모호하면 다른 약의 근거를 섞지 않고 모두 —로 둔다', () => {
    render(<Harness initial={doc(PROBABLE, {
      suspectRows: [drug(), drug({ drug: '합성약 B', action: '투여중지' })],
      evalSummary: withPairs([
        { ...pair('합성약 A', PROBABLE), source: 'ai', aiKorItems: aiKor() },
        { ...pair('합성약 B', PROBABLE), source: 'ai', aiKorItems: aiKor() },
      ]),
    })} />);
    expectAllUnmarked();
  });
});
