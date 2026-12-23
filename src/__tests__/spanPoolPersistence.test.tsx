import { act, cleanup, fireEvent, render, renderHook, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

const { invoke } = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock('@tauri-apps/api/core', () => ({ invoke }));

import { EmrOriginBackFace } from '../components/emr/EmrOriginBackFace';
import { indexEmrLocal } from '../domain/emrIndex/index';
import { loadEmrIndexSafe } from '../services/tauri/emr';
import { useEmrRepullUi } from '../workspace/useEmrRepullUi';

const caseId = 'case_pool_write';
const raw = '2026-12-01 외래경과 작성과: 내과\n합성정 10mg 복용 후 발진 발생함.\n';
const stored = indexEmrLocal(raw, caseId, { referenceDate: '2026-12-16' });

/** 설치된 앱에서 원문은 읽히지만 제외 상태를 저장하지 못하는 경우다. */
beforeEach(() => {
  (window as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__ = {};
  invoke.mockImplementation(async (command: string) => {
    if (command === 'update_emr_span_pool_cmd') throw new Error('database is locked');
    return command === 'search_emr_spans_cmd' ? [] : structuredClone(stored);
  });
});
afterEach(() => {
  cleanup();
  invoke.mockReset();
  delete (window as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__;
});

test('제외를 저장하지 못하면 제외됐다고 표시하지 않고 실패를 알린다', async () => {
  render(<EmrOriginBackFace caseId={caseId} rawText={raw} />);
  const back = screen.getByRole('region', { name: '원문 · AI 반영 현황' });
  fireEvent.click(await within(back).findByRole('button', { name: /원문 항목/ }));
  fireEvent.click(within(back).getByRole('button', { name: '보고서에서 제외' }));
  expect(await within(back).findByRole('status')).toHaveTextContent('저장하지 못해 바꾸지 않았습니다. 다시 시도해 주세요.');
  // 다음 리뷰가 읽을 상태와 화면이 같아야 한다.
  expect((await loadEmrIndexSafe(caseId))?.curation[0].pool).toBe('active');
  expect(back.querySelector('[data-pool="folded"]')).toBeNull();
  expect(within(back).getByRole('button', { name: '보고서에서 제외' })).toBeEnabled();
});

test('재조회한 원문의 편입을 저장하지 못하면 편입했다고 알리지 않는다', async () => {
  const showToast = vi.fn();
  const { result } = renderHook(() => useEmrRepullUi({ caseId, showToast }));
  const hit = { span: stored.spans[0], annotation: stored.annotations[0], pool: 'folded' as const, snippet: '' };
  await act(() => result.current.promoteRepulledSpan(hit));
  expect(showToast).toHaveBeenCalledExactlyOnceWith('S0001 원문 스팬을 편입하지 못했습니다.');
  expect(result.current.docVersion).toBe(0);
});
