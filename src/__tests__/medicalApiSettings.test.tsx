import { StrictMode } from 'react';
import { type MfdsApiCheckItem } from '../services/tauri/settings';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { MedicalApiSettings } from '../components/MedicalApiSettings';


describe('MedicalApiSettings', () => {
  it('shows saved/active API summary and MFDS 3-service status list', () => {
    render(
      <MedicalApiSettings
        dataGoKr={{ value: '', setValue: vi.fn(), connected: true }}
        openFda={{ value: '', setValue: vi.fn(), connected: false }}
        ncbi={{ value: '', setValue: vi.fn(), connected: true }}
        saveKey={vi.fn(async () => {})}
        removeKey={vi.fn(async () => {})}
        refreshStatus={vi.fn(async () => {})}
      />,
    );

    const summary = screen.getByTestId('saved-medical-apis-summary');
    expect(summary).toHaveTextContent('식약처 data.go.kr · 키 저장됨');
    expect(summary).toHaveTextContent('FDA openFDA · 기본 연결');
    expect(summary).toHaveTextContent('NCBI PubMed · 키 저장됨');
    expect(summary).toHaveTextContent('NLM RxNorm · 기본 활성');
    expect(summary).toHaveTextContent('NLM DailyMed · 기본 활성');

    const list = screen.getByTestId('mfds-service-status-list');
    expect(list).toHaveTextContent('의약품 제품 허가정보 (v08)');
    expect(list).toHaveTextContent('의약품개요정보 (e약은요)');
    expect(list).toHaveTextContent('DUR 품목정보 (병용·노인·용량주의)');
    expect(list).toHaveTextContent('키 저장됨 · 미점검');
  });

  it('runs MFDS 3-service connection check and displays per-API results without exposing keys', async () => {
    const onCheckMfdsApis = vi.fn(async () => [
      {
        id: 'perm_v08',
        label: '의약품 제품 허가정보 (v08)',
        service: 'DrugPrdtPrmsnInfoService08',
        ok: true,
        status: '정상 확인됨 ✓',
        detail: '정상 응답 확인',
      },
      {
        id: 'easy_drug',
        label: '의약품개요정보 (e약은요)',
        service: 'DrbEasyDrugInfoService',
        ok: true,
        status: '정상 확인됨 ✓',
        detail: '정상 응답 확인',
      },
      {
        id: 'dur',
        label: 'DUR 품목정보 (병용·노인·용량주의)',
        service: 'DURPrdlstInfoService03',
        ok: false,
        status: '미신청 · 권한 없음',
        detail: '포털에서 해당 API 활용신청 상태를 확인하세요.',
      },
    ]);

    render(
      <MedicalApiSettings
        dataGoKr={{ value: '', setValue: vi.fn(), connected: true }}
        openFda={{ value: '', setValue: vi.fn(), connected: false }}
        ncbi={{ value: '', setValue: vi.fn(), connected: false }}
        saveKey={vi.fn(async () => {})}
        removeKey={vi.fn(async () => {})}
        refreshStatus={vi.fn(async () => {})}
        onCheckMfdsApis={onCheckMfdsApis}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: '연결 확인' }));
    await waitFor(() => expect(onCheckMfdsApis).toHaveBeenCalledTimes(1));

    const list = screen.getByTestId('mfds-service-status-list');
    expect(list).toHaveTextContent('정상 확인됨 ✓');
    expect(list).toHaveTextContent('미신청 · 권한 없음');
  });

  it('keeps MFDS check results working after a StrictMode effect replay', async () => {
    const onCheckMfdsApis = vi.fn(async () => [
      {
        id: 'perm_v08',
        label: '의약품 제품 허가정보 (v08)',
        service: 'DrugPrdtPrmsnInfoService08',
        ok: true,
        status: '정상 확인됨 ✓',
        detail: '정상 응답 확인',
      },
    ]);

    render(
      <StrictMode>
        <MedicalApiSettings
          dataGoKr={{ value: '', setValue: vi.fn(), connected: true }}
          openFda={{ value: '', setValue: vi.fn(), connected: false }}
          ncbi={{ value: '', setValue: vi.fn(), connected: false }}
          saveKey={vi.fn(async () => {})}
          removeKey={vi.fn(async () => {})}
          refreshStatus={vi.fn(async () => {})}
          onCheckMfdsApis={onCheckMfdsApis}
        />
      </StrictMode>,
    );

    fireEvent.click(screen.getByRole('button', { name: '연결 확인' }));
    await waitFor(() => expect(onCheckMfdsApis).toHaveBeenCalledTimes(1));
    await waitFor(() =>
      expect(screen.getByTestId('mfds-service-status-list')).toHaveTextContent('정상 확인됨 ✓'),
    );
  });

  it('hides internal service identifiers from visible text and keeps them in tooltips', () => {
    render(
      <MedicalApiSettings
        dataGoKr={{ value: '', setValue: vi.fn(), connected: true }}
        openFda={{ value: '', setValue: vi.fn(), connected: false }}
        ncbi={{ value: '', setValue: vi.fn(), connected: false }}
        saveKey={vi.fn(async () => {})}
        removeKey={vi.fn(async () => {})}
        refreshStatus={vi.fn(async () => {})}
      />,
    );

    const list = screen.getByTestId('mfds-service-status-list');
    for (const service of [
      'DrugPrdtPrmsnInfoService08',
      'DrbEasyDrugInfoService',
      'DURPrdlstInfoService03',
    ]) {
      expect(list).not.toHaveTextContent(service);
      expect(list.querySelector(`[title*="${service}"]`)).not.toBeNull();
    }
    expect(screen.getByText('의약품 제품 허가정보 (v08)').closest('[title]')).toHaveAttribute(
      'title',
      expect.stringContaining('DrugPrdtPrmsnInfoService08'),
    );
  });

  it('ignores a late MFDS check response after the key is removed', async () => {
    let resolveCheck: (items: MfdsApiCheckItem[]) => void = () => {};
    const onCheckMfdsApis = vi.fn(
      () =>
        new Promise<MfdsApiCheckItem[]>((resolve) => {
          resolveCheck = resolve;
        }),
    );
    const removeKey = vi.fn(
      async (_name: string, _message: string, afterRemove: () => Promise<void>) => {
        await afterRemove();
      },
    );

    render(
      <MedicalApiSettings
        dataGoKr={{ value: '', setValue: vi.fn(), connected: true }}
        openFda={{ value: '', setValue: vi.fn(), connected: false }}
        ncbi={{ value: '', setValue: vi.fn(), connected: false }}
        saveKey={vi.fn(async () => {})}
        removeKey={removeKey}
        refreshStatus={vi.fn(async () => {})}
        onCheckMfdsApis={onCheckMfdsApis}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: '연결 확인' }));
    await waitFor(() => expect(onCheckMfdsApis).toHaveBeenCalledTimes(1));

    fireEvent.click(screen.getByRole('button', { name: '해제' }));
    await waitFor(() => expect(removeKey).toHaveBeenCalledTimes(1));

    resolveCheck([
      {
        id: 'perm_v08',
        label: '의약품 제품 허가정보 (v08)',
        service: 'DrugPrdtPrmsnInfoService08',
        ok: true,
        status: '정상 확인됨 ✓',
        detail: '정상 응답 확인',
      },
    ]);

    await waitFor(() =>
      expect(screen.getByTestId('mfds-service-status-list')).not.toHaveTextContent(
        '정상 확인됨',
      ),
    );
  });

  it('does not update state when a check resolves after unmount', async () => {
    let resolveCheck: (items: MfdsApiCheckItem[]) => void = () => {};
    const onCheckMfdsApis = vi.fn(
      () =>
        new Promise<MfdsApiCheckItem[]>((resolve) => {
          resolveCheck = resolve;
        }),
    );
    const view = render(
      <MedicalApiSettings
        dataGoKr={{ value: '', setValue: vi.fn(), connected: true }}
        openFda={{ value: '', setValue: vi.fn(), connected: false }}
        ncbi={{ value: '', setValue: vi.fn(), connected: false }}
        saveKey={vi.fn(async () => {})}
        removeKey={vi.fn(async () => {})}
        refreshStatus={vi.fn(async () => {})}
        onCheckMfdsApis={onCheckMfdsApis}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: '연결 확인' }));
    await waitFor(() => expect(onCheckMfdsApis).toHaveBeenCalledTimes(1));
    view.unmount();
    resolveCheck([]);
    await Promise.resolve();
    expect(onCheckMfdsApis).toHaveBeenCalledTimes(1);
  });
});
