import { useState } from 'react';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { App } from '../App';
import { A4AdrTable } from '../components/a4/A4AdrTable';
import { A4ConcomTable } from '../components/a4/A4ConcomTable';
import { A4SuspectTable } from '../components/a4/A4SuspectTable';
import { createBlankCase, DEFAULT_REPORT_CONFIG } from '../data/seedCases';
import * as tauriAi from '../services/tauri/ai';
import * as tauriClinical from '../services/tauri/clinical';
import * as tauriLiterature from '../services/tauri/literature';
import type { AdrCase } from '../types/adr';
import { blankAdrRow } from '../workspace/caseBlank';
import { buildKaersReportText, kaersCopyWarnings } from '../workspace/kaersReportText';
import { installWorkspaceTestHooks, openNewBlankInEditor, startReviewFromWrite } from './support/workspaceTestHarness';

afterEach(() => cleanup());

const CONFLICT = 'AI 상향 근거 불일치, 규칙 등급 유지';

/** 중대성 미입력, 원문과 다른 용량, 다른 약의 용량, 계속 투여한 약의 Probable 등급이 함께 있는 합성 사례. */
function riskyCase(): AdrCase {
  const c = createBlankCase();
  const source = '합성약 A 10mg을 2026-07-01 투여 후 발진. 같은 용량으로 계속 투여함. 합성약 B 500mg 병용.';
  return {
    ...c,
    detail: source,
    rawEmr: source,
    originalDetail: source,
    opinion: '합성약 A 90mg 투여 후 발진이 발생하였습니다.',
    suspectRows: [{ drug: '합성약 A', kpicQuery: '', dose: '500mg', doseNote: '', freq: '', interval: '', startDate: '2026-07-01', endDate: '', indication: '', meddraCode: '', action: '용량변경없음', rechallenge: '모름', lot: '' }],
    concomRows: [{ drug: '합성약 B', kpicQuery: '', dose: '500mg', doseNote: '', freq: '', interval: '', startDate: '', endDate: '', indication: '', meddraCode: '', action: '', note: '' }],
    adrRows: [{ ...blankAdrRow('발진'), startDate: '2026-07-01' }],
    evalSummary: {
      ...c.evalSummary,
      who: 'Probable (상당히 확실함)',
      pairEvals: [{ id: 'p', drug: '합성약 A', term: '발진', who: 'Possible (가능함)', aiWho: 'Probable (상당히 확실함)', ruleWho: 'Possible (가능함)', kor: '가능함', naranjo: '3', ctcae: '', sae: '', outcome: '', source: 'ai', gradeConflict: CONFLICT }],
    },
  };
}

describe('조용한 보고 흐름', () => {
  test('복사되는 보고 글에는 앱의 내부 확인 문구가 없다', () => {
    const report = buildKaersReportText(riskyCase(), DEFAULT_REPORT_CONFIG);
    const copied = [report.allText, ...report.sections.map((s) => s.text)].join('\n');
    expect(copied).toContain('합성약 A — 발진');
    expect(copied).not.toContain('AI 추정');
    expect(copied).not.toContain('근거 확인 필요');
    expect(copied).not.toContain(CONFLICT);
  });

  test('중대성·용량 불일치·계속 투여 Probable 경고는 복사 전 확인 목록에 남는다', () => {
    const warnings = kaersCopyWarnings(riskyCase()).join(' | ');
    expect(warnings).toContain('SAE(중대성) 미확인');
    expect(warnings).toContain('WHO-UMC 등급을 확인할 쌍이 있습니다(발진)');
    expect(warnings).toContain('검토의견에 원문 대조가 필요한 수치');
    expect(warnings).toContain('표에 원문 대조가 필요한 수치');
  });

  test('직접 추가한 새 행에는 아무도 쓰지 않은 임상 값이 없다', () => {
    let latest = createBlankCase();
    const Harness = () => {
      const [curCase, setCase] = useState(latest);
      const update = (updater: (prev: AdrCase) => AdrCase) => setCase((p) => (latest = updater(p)));
      return (
        <>
          <A4AdrTable curCase={curCase} onUpdateCase={update} pairEvals={[]} expandedAdrEval={null} setExpandedAdrEval={() => {}} />
          <A4SuspectTable curCase={curCase} onUpdateCase={update} />
          <A4ConcomTable curCase={curCase} onUpdateCase={update} />
        </>
      );
    };
    render(<Harness />);
    fireEvent.click(screen.getByRole('button', { name: '+ 이상반응 행 추가' }));
    fireEvent.click(screen.getByRole('button', { name: '+ 의심약 추가' }));
    fireEvent.click(screen.getByRole('button', { name: '+ 병용약 추가' }));

    for (const row of [latest.adrRows[0], latest.suspectRows[0], latest.concomRows[0]]) {
      expect(Object.values(row).filter(Boolean)).toEqual([]);
    }
    // 값이 비었으면 선택 상자도 첫 선택지를 보여 주지 않는다.
    for (const name of ['의심약 투여 조치 1', '의심약 재투여 여부 1', '병용약 투여 조치 1', '이상반응 회복여부 1']) {
      expect(screen.getByRole('combobox', { name })).toHaveValue('');
    }
  });

  test('MedDRA 용어로 만드는 새 이상반응 행에도 회복 결과를 미리 넣지 않는다', () => {
    expect(blankAdrRow('발진', '10037844')).toEqual({ term: '발진', meddra: '10037844', startDate: '', endDate: '', timeNote: '', outcome: '', sae: '', action: '' });
  });
});

describe('리뷰에서 복사까지', () => {
  installWorkspaceTestHooks();

  test('확인 버튼을 누르지 않고 리뷰 → KAERS → 전체 복사가 된다', async () => {
    const reply = '```adr-update\n{"opinion":"합성 검토의견입니다.","questions":[]}\n```';
    const send = vi.spyOn(tauriAi, 'sendLlmChatSafe').mockResolvedValue({ ok: true, data: { reply, providerUsed: 'ollama', modelUsed: 'synthetic', phiMasked: false } });
    const evaluate = vi.spyOn(tauriClinical, 'evaluateCausalitySafe').mockResolvedValue(null);
    const lookup = vi.spyOn(tauriLiterature, 'fetchLiteratureSafe').mockResolvedValue([]);
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
    try {
      const { container } = render(<App />);
      openNewBlankInEditor();
      const editor = container.querySelector('[data-asec="detail"] .a4-editor') as HTMLDivElement;
      editor.textContent = '합성약 A 투여 후 발진.';
      fireEvent.input(editor);
      fireEvent.blur(editor);
      startReviewFromWrite();
      await screen.findByRole('button', { name: '다시 리뷰' });
      await waitFor(() => expect(screen.queryByRole('button', { name: '작업 중단' })).not.toBeInTheDocument());

      const pane = document.getElementById('rightPane') as HTMLElement;
      for (const name of ['확인 완료', '미확인 항목을 남기고 종료']) {
        expect(within(pane).queryByRole('button', { name })).not.toBeInTheDocument();
      }
      expect(within(pane).queryByText(/단계로 이동할까요/)).not.toBeInTheDocument();

      fireEvent.click(within(pane).getByRole('tab', { name: /KAERS/ }));
      fireEvent.click(within(pane).getByRole('button', { name: '전체 복사' }));
      expect(writeText).toHaveBeenCalledTimes(1);
      expect(writeText.mock.calls[0][0]).toContain('합성 검토의견입니다.');
    } finally {
      send.mockRestore();
      evaluate.mockRestore();
      lookup.mockRestore();
    }
  });
});
