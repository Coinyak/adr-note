import { test } from 'node:test';
import assert from 'node:assert/strict';
import { evaluateGate } from './adr-quality-gate.mjs';

const pass = { base: 'main', fork: false, linux: 'success', ui: 'success', build: 'success', windows: 'success' };
test('requires every Linux and targeted Windows job to succeed', () => {
  assert.equal(evaluateGate(pass), true);
  for (const key of ['linux', 'ui', 'build', 'windows']) {
    for (const result of ['failure', 'cancelled', 'skipped', '']) {
      assert.equal(evaluateGate({ ...pass, [key]: result }), false, `${key}: ${result}`);
    }
  }
});
test('requires explicitly skipped Windows jobs on other base branches', () => {
  const other = { ...pass, base: 'feature', build: 'skipped', windows: 'skipped' };
  assert.equal(evaluateGate(other), true);
  assert.equal(evaluateGate({ ...other, build: 'failure' }), false);
  assert.equal(evaluateGate({ ...other, windows: 'cancelled' }), false);
});
test('forks targeting Windows-required branches fail closed', () => {
  for (const base of ['main', 'codex/distribution-hardening']) {
    assert.equal(evaluateGate({ ...pass, base, fork: true, build: 'skipped', windows: 'skipped' }), false);
    assert.equal(evaluateGate({ ...pass, base, fork: true }), false);
  }
});
test('missing base or fork metadata fails closed', () => {
  assert.equal(evaluateGate({ ...pass, base: '' }), false);
  assert.equal(evaluateGate({ ...pass, fork: undefined }), false);
});
