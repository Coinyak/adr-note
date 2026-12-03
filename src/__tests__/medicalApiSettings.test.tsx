import { fireEvent, render, screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { MedicalApiSettings } from '../components/MedicalApiSettings';

describe('MedicalApiSettings', () => {
  it('routes synthetic key drafts and disconnect actions to the matching provider', () => {
    const saveKey = vi.fn().mockResolvedValue(undefined);
    const removeKey = vi.fn().mockResolvedValue(undefined);
    const refreshStatus = vi.fn().mockResolvedValue(undefined);
    const field = (value: string) => ({ value, setValue: vi.fn(), connected: true });
    render(<MedicalApiSettings dataGoKr={field('synthetic-kr')} openFda={field('synthetic-fda')} ncbi={field('synthetic-ncbi')} saveKey={saveKey} removeKey={removeKey} refreshStatus={refreshStatus} />);

    const providers = [
      ['식약처 공공데이터 API 키', 'data_go_kr_api_key', 'synthetic-kr'],
      ['FDA openFDA API 키', 'openfda_api_key', 'synthetic-fda'],
      ['NCBI PubMed API 키', 'ncbi_pubmed_api_key', 'synthetic-ncbi'],
    ];
    for (const [label, name, value] of providers) {
      const row = screen.getByLabelText(label).parentElement!;
      fireEvent.click(within(row).getByRole('button', { name: '저장' }));
      expect(saveKey).toHaveBeenLastCalledWith(name, value, expect.any(Function), expect.any(String), expect.any(Function));
      fireEvent.click(within(row).getByRole('button', { name: '해제' }));
      expect(removeKey).toHaveBeenLastCalledWith(name, expect.any(String), expect.any(Function));
    }
  });
});
