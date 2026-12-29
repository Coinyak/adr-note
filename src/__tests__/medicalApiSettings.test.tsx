import { StrictMode, type ComponentProps } from 'react';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { MedicalApiSettings } from '../components/MedicalApiSettings';
import { MFDS_APPLY_PURPOSE, MFDS_SERVICES } from '../domain/mfdsServices';
import type { MfdsApiCheckItem } from '../services/tauri/settings';

const field = (connected: boolean) => ({ value: '', setValue: vi.fn(), connected });
const results = (failed: Record<string, string> = {}): MfdsApiCheckItem[] => MFDS_SERVICES.map(({ id, label }) => ({
  id, label, service: 'SyntheticService', ok: !failed[id], status: failed[id] ?? '정상 확인됨 ✓', detail: '',
}));
const settings = (over: Partial<ComponentProps<typeof MedicalApiSettings>> = {}) => (
  <MedicalApiSettings
    dataGoKr={field(true)} openFda={field(false)} ncbi={field(false)}
    saveKey={vi.fn(async () => {})}
    removeKey={vi.fn(async (_name: string, _message: string, afterRemove: () => Promise<void>) => { await afterRemove(); })}
    refreshStatus={vi.fn(async () => {})}
    {...over}
  />
);
const card = () => screen.getByTestId('mfds-api-card');
const applyLinks = () => within(card()).queryAllByRole('link', { name: /활용신청/ });
const steps = () => within(card()).getByText(/신청 방법/).closest('details');

describe('의학 API 설정', () => {
  it('키가 없으면 서비스마다 얻는 것과 신청 페이지, 신청 방법을 보여 준다', async () => {
    const check = vi.fn(async () => results());
    render(settings({ dataGoKr: field(false), onCheckMfdsApis: check }));
    expect(card()).toHaveTextContent('키 미입력');
    expect(card()).toHaveTextContent('1일 최대용량 · 최대 투여기간 · 성분별 병용금기');
    expect(applyLinks().map((link) => link.getAttribute('href'))).toEqual(MFDS_SERVICES.map(({ applyUrl }) => applyUrl));
    expect(steps()).toHaveAttribute('open');
    expect(check).not.toHaveBeenCalled();

    const writeText = vi.fn(async () => {});
    vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText } });
    fireEvent.click(within(card()).getByRole('button', { name: '복사' }));
    expect(await within(card()).findByRole('button', { name: '복사됨' })).toBeInTheDocument();
    expect(writeText).toHaveBeenCalledWith(MFDS_APPLY_PURPOSE);
    vi.unstubAllGlobals();
  });

  it('키가 있으면 화면을 열 때 확인하고, 모두 되면 신청 안내를 접는다', async () => {
    render(<StrictMode>{settings({ onCheckMfdsApis: vi.fn(async () => results()) })}</StrictMode>);
    expect(await screen.findByText('4개 중 4개 사용 중')).toBeInTheDocument();
    expect(applyLinks()).toEqual([]);
    expect(steps()).not.toHaveAttribute('open');
    expect(card()).not.toHaveTextContent('SyntheticService');
  });

  it('신청하지 않은 서비스에만 신청 단추를 보이고, 신청한 뒤 다시 확인할 수 있다', async () => {
    const check = vi.fn(async () => results()).mockResolvedValueOnce(results({ dur_ingredient: '미신청 · 권한 없음', dur: '일일 호출 한도 초과' }));
    render(settings({ onCheckMfdsApis: check }));
    expect(await screen.findByText('4개 중 2개 사용 중')).toBeInTheDocument();
    expect(applyLinks().map((link) => link.getAttribute('aria-label'))).toEqual(['DUR 성분정보 활용신청']);
    expect(card()).toHaveTextContent('일일 호출 한도 초과');
    expect(steps()).toHaveAttribute('open');
    expect(steps()).toHaveTextContent('키를 다시 넣지 않아도 됩니다');
    fireEvent.click(screen.getByRole('button', { name: '연결 확인' }));
    expect(await screen.findByText('4개 중 4개 사용 중')).toBeInTheDocument();
  });

  it('확인에 실패하면 점검 실패로 알린다', async () => {
    render(settings({ onCheckMfdsApis: vi.fn(async () => { throw new Error('offline'); }) }));
    expect(await screen.findByText('4개 중 0개 사용 중')).toBeInTheDocument();
    expect(screen.getAllByText('점검 실패')).toHaveLength(4);
    expect(applyLinks()).toEqual([]);
  });

  it('키를 해제하거나 화면을 떠난 뒤에 온 결과는 버린다', async () => {
    let resolve: (items: MfdsApiCheckItem[]) => void = () => {};
    const check = vi.fn(() => new Promise<MfdsApiCheckItem[]>((done) => { resolve = done; }));
    const view = render(settings({ onCheckMfdsApis: check }));
    await waitFor(() => expect(check).toHaveBeenCalledTimes(1));
    fireEvent.click(screen.getByRole('button', { name: '해제' }));
    await waitFor(() => expect(card()).toHaveTextContent('키 저장됨'));
    resolve(results());
    await Promise.resolve();
    expect(card()).not.toHaveTextContent('사용 중');
    view.unmount();
    resolve(results());
  });

  it('신청 없이 쓰는 자료를 알리고, 선택 키는 접어 둔다', () => {
    const saveKey = vi.fn(async () => {});
    render(settings({ ncbi: { ...field(true), value: 'synthetic' }, saveKey }));
    const open = screen.getByTestId('open-medical-sources');
    for (const text of ['PubMed', '초록', 'LiverTox', 'DailyMed', '신청 없이 쓰는 자료']) expect(open).toHaveTextContent(text);
    expect(within(open).getByText(/조회 한도를 늘리는 키/).closest('details')).not.toHaveAttribute('open');
    fireEvent.click(within(open).getByRole('button', { name: 'NCBI PubMed 키 저장', hidden: true }));
    expect(saveKey).toHaveBeenCalledWith('ncbi_pubmed_api_key', 'synthetic', expect.any(Function), 'NCBI PubMed API 키를 저장했습니다.', expect.any(Function));
    expect(within(open).getAllByRole('button', { name: /키 해제/, hidden: true })).toHaveLength(1);
  });
});
