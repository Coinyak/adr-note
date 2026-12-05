import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { fileURLToPath } from 'node:url';
import { assessJobs } from './adr-release-barrier.mjs';

const self = 'windows-installed-app (exe, fresh)';
const required = ['test-and-lint', 'browser-ui', 'build-installers', 'windows-installed-app (exe, upgrade)', 'windows-installed-app (msi, fresh)', 'windows-installed-app (msi, upgrade)'];
const jobs = () => [{ name: self, status: 'in_progress', conclusion: null }, ...required.map(name => ({ name, status: 'completed', conclusion: 'success' }))];
test('only the elected active job may publish after every peer succeeds', () => {
  assert.equal(assessJobs(jobs()), 'ready');
  for (const name of required) {
    assert.equal(assessJobs(jobs().filter(j => j.name !== name)), 'waiting');
    for (const conclusion of ['failure', 'cancelled', 'skipped', 'timed_out']) {
      assert.equal(assessJobs(jobs().map(j => j.name === name ? { ...j, conclusion } : j)), 'failed');
    }
    assert.equal(assessJobs(jobs().map(j => j.name === name ? { ...j, status: 'in_progress', conclusion: null } : j)), 'waiting');
  }
});
test('missing or duplicated publisher or duplicated peer fails closed', () => {
  assert.equal(assessJobs(jobs().filter(j => j.name !== self)), 'failed');
  assert.equal(assessJobs([...jobs(), jobs()[0]]), 'failed');
  assert.equal(assessJobs([...jobs(), jobs()[1]]), 'failed');
  assert.equal(assessJobs(jobs().map(j => j.name === self ? { ...j, status: 'completed', conclusion: 'success' } : j)), 'failed');
});
test('rejects untrusted invocation before contacting GitHub', () => {
  const result = spawnSync(process.execPath, [fileURLToPath(new URL('./adr-release-barrier.mjs', import.meta.url))], { env: { PATH: process.env.PATH }, encoding: 'utf8' });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /invalid trusted run metadata/);
});
test('requires both successful same-attempt jobs and the unchanged main commit', async () => {
  const sha = 'a'.repeat(40);
  let mainSha = sha;
  const paths = [];
  const server = createServer((req, res) => {
    paths.push(req.url);
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify(req.url.includes('/jobs?') ? { jobs: jobs() } : { object: { sha: mainSha } }));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const execute = async () => {
    const child = spawn(process.execPath, [fileURLToPath(new URL('./adr-release-barrier.mjs', import.meta.url))], { env: { ...process.env, GH_TOKEN: 'synthetic', GITHUB_API_URL: `http://127.0.0.1:${server.address().port}`, GITHUB_REPOSITORY: 'example/repo', GITHUB_RUN_ID: '123', GITHUB_RUN_ATTEMPT: '2', GITHUB_SHA: sha, GITHUB_REF: 'refs/heads/main', GITHUB_EVENT_NAME: 'workflow_dispatch' }, stdio: 'ignore' });
    return (await once(child, 'exit'))[0];
  };
  try {
    assert.equal(await execute(), 0);
    mainSha = 'b'.repeat(40);
    assert.equal(await execute(), 1);
    assert(paths.some(path => path.includes('/actions/runs/123/attempts/2/jobs?')));
  } finally { server.close(); }
});
