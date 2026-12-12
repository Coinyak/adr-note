
import { deleteCaseSafe, getUnsavedCaseIds, saveCaseSafe } from '../services/tauri/save';
import { saveSettingsSafe } from '../services/tauri/settings';import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';


const invoke = vi.fn();

function deferred() {
  let resolve!: () => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<void>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

const save = (id: string, payload: string) => saveCaseSafe(id, payload, '2026-01-01', payload);

describe('desktop persistence queues', () => {
  beforeEach(() => {
    Object.defineProperty(window, '__TAURI_INTERNALS__', { value: { invoke }, configurable: true });
    invoke.mockReset();
  });
  afterEach(() => {
    Reflect.deleteProperty(window, '__TAURI_INTERNALS__');
  });

  test('serializes writes for one case while another case can finish independently', async () => {
    const first = deferred();
    const second = deferred();
    const other = deferred();
    invoke.mockImplementation((_command, args) => {
      if (args.id === 'other') return other.promise;
      return args.payloadJson === 'first' ? first.promise : second.promise;
    });
    const a = save('case', 'first');
    const b = save('case', 'second');
    const c = save('other', 'other payload');
    await vi.waitFor(() => expect(invoke).toHaveBeenCalledTimes(2));
    expect(invoke.mock.calls.map(([, args]) => args.payloadJson)).toEqual(['first', 'other payload']);
    expect(getUnsavedCaseIds().sort()).toEqual(['case', 'other']);
    other.resolve();
    await c;
    expect(getUnsavedCaseIds()).toEqual(['case']);
    first.resolve();
    await a;
    await vi.waitFor(() => expect(invoke).toHaveBeenCalledTimes(3));
    expect(invoke.mock.calls[2][1].payloadJson).toBe('second');
    second.resolve();
    await b;
    expect(getUnsavedCaseIds()).toEqual([]);
  });

  test('retains a failed case as unsaved until a retry succeeds', async () => {
    const failed = deferred();
    const retry = deferred();
    invoke.mockReturnValueOnce(failed.promise).mockReturnValueOnce(retry.promise);
    const first = save('case', 'first');
    const rejection: Promise<unknown> = first.catch((error: unknown) => error);
    await vi.waitFor(() => expect(invoke).toHaveBeenCalledTimes(1));
    failed.reject(new Error('disk error'));
    const error = await rejection;
    expect(error).toBeInstanceOf(Error);
    if (!(error instanceof Error)) throw new Error('Expected save to reject with an Error');
    expect(error.message).toBe('disk error');
    expect(getUnsavedCaseIds()).toEqual(['case']);
    const second = save('case', 'retry');
    await vi.waitFor(() => expect(invoke).toHaveBeenCalledTimes(2));
    expect(getUnsavedCaseIds()).toEqual(['case']);
    retry.resolve();
    await second;
    expect(getUnsavedCaseIds()).toEqual([]);
  });

  test('waits for a pending case write before deleting it', async () => {
    const write = deferred();
    invoke.mockImplementation((command) => command === 'save_case_cmd' ? write.promise : Promise.resolve());
    const pending = save('case', 'first');
    const deletion = deleteCaseSafe('case');
    await vi.waitFor(() => expect(invoke).toHaveBeenCalledTimes(1));
    expect(invoke.mock.calls[0][0]).toBe('save_case_cmd');
    write.resolve();
    await Promise.all([pending, deletion]);
    expect(invoke.mock.calls.map(([command]) => command)).toEqual(['save_case_cmd', 'delete_case_cmd']);
    expect(invoke.mock.calls[1][1]).toEqual({ id: 'case' });
    expect(getUnsavedCaseIds()).toEqual([]);
  });

  test('serializes settings writes in their original order', async () => {
    const first = deferred();
    const second = deferred();
    invoke.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
    const a = saveSettingsSafe({ onboardingDone: false });
    const b = saveSettingsSafe({ onboardingDone: true });
    await vi.waitFor(() => expect(invoke).toHaveBeenCalledTimes(1));
    expect(invoke.mock.calls[0].slice(0, 2)).toEqual(['save_settings_cmd', { content: '{"onboardingDone":false}' }]);
    first.resolve();
    await a;
    await vi.waitFor(() => expect(invoke).toHaveBeenCalledTimes(2));
    expect(invoke.mock.calls[1].slice(0, 2)).toEqual(['save_settings_cmd', { content: '{"onboardingDone":true}' }]);
    second.resolve();
    await b;
  });
});
