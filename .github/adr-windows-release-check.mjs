import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { publish, releasePlan } from './adr-windows-release.mjs';

const workflow = name => readFileSync(new URL(`./workflows/${name}.yml`, import.meta.url), 'utf8');
test('only a verified dispatch can publish stable, self-hosted can only publish preview', () => {
  const hosted = workflow('ci-release');
  const local = workflow('personal-release-selfhosted');
  assert.ok(hosted.includes('release_channel:'));
  assert.match(hosted, /release_channel:[^]*?default: stable\s+options: \[stable, preview\]/);
  const publish = hosted.slice(hosted.indexOf('- name: Publish verified Windows release'));
  assert.match(publish, /success\(\).*workflow_dispatch.*inputs.personal_release && !inputs.verify_personal_release_only.*refs\/heads\/main.*'exe'.*'fresh'/);
  assert.match(publish, /inputs.release_channel/);
  assert.match(publish, /node \.github\/adr-windows-release.mjs/);
  const steps = ['adr-release-barrier.mjs', 'verify-update-signature.mjs', 'adr-windows-release.mjs'];
  const positions = steps.map(step => hosted.indexOf(step));
  assert.ok(positions[0] > 0 && positions[0] < positions[1] && positions[1] < positions[2]);
  assert.match(local, /node \.github\/adr-windows-release.mjs preview /);
  assert.doesNotMatch(hosted + local, /gh release delete|--cleanup-tag|--method DELETE/);
});

test('releases are not cancelled by merges and never use cached or PR-only build output', () => {
  const hosted = workflow('ci-release').replaceAll('\r\n', '\n');
  assert.match(hosted, /group: .*github\.event_name == 'workflow_dispatch' && 'manual' \|\| 'auto'/);
  assert.match(hosted, /cancel-in-progress: \$\{\{ github\.event_name != 'workflow_dispatch' && !startsWith\(github\.ref, 'refs\/tags\/'\) \}\}/);
  const steps = hosted.split(/\n(?= {6}- )/).filter(step => /rust-cache@|tauri-pr-build/.test(step));
  assert.equal(steps.length, 2);
  for (const step of steps) assert.match(step, /\n {8}if: github\.event_name == 'pull_request'\n/);
  assert.match(steps[0], /save-if: false/);
});

test('only main saves the Windows cache, under the key PRs restore', () => {
  const [ci, cache] = ['ci-release', 'windows-rust-cache'].map(name => workflow(name).replaceAll('\r\n', '\n'));
  assert.match(cache, /\non:\n {2}push:\n {4}branches: \[main\]\n\n/);
  assert.match(cache, /cancel-in-progress: false/);
  for (const pattern of [/RUST_VERSION: \S+/, /shared-key: \S+/, /workspaces: \S+/, /rust-cache@\S+/, /--config \S+/]) {
    assert.equal(cache.match(pattern)?.[0], ci.match(pattern)?.[0]);
    assert.ok(cache.match(pattern));
  }
});

test('every external action is pinned to a full commit', () => {
  for (const name of ['ci-release', 'docs', 'personal-release-selfhosted', 'windows-rust-cache']) {
    const uses = workflow(name).match(/uses: \S+/g);
    assert.ok(uses.length > 0);
    for (const use of uses) assert.match(use, /@[0-9a-f]{40}$/);
  }
});

test('no silent fallback, tag reuse or backwards updates', () => {
  for (const channel of ['', 'test', undefined]) assert.throws(() => releasePlan(channel, '1.0.0', []));
  for (const version of ['1.0', '1.0.0-beta', '1.0.0+1', '1.01.0']) {
    assert.throws(() => releasePlan('stable', version, []));
  }
  assert.throws(() => releasePlan('stable', '1.0.9', ['personal-v1.0.10']));
  assert.throws(() => releasePlan('stable', '1.0.9', ['personal-v1.0.9']));
  assert.throws(() => releasePlan('preview', '1.0.9', ['preview-v1.0.9']));
  assert.equal(releasePlan('stable', '1.0.10', ['preview-v1.0.10', 'personal-v1.0.9']).tag, 'personal-v1.0.10');
});

function fixture(t, channel, failure) {
  const dir = mkdtempSync(join(tmpdir(), 'adr-update-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const sha = 'a'.repeat(40);
  const stable = channel === 'stable';
  const tag = (stable ? 'personal-v' : 'preview-v') + '1.0.10';
  const files = [];
  const calls = [];
  const assets = ['-setup.exe', '-setup.exe.sig', '.msi', '.msi.sig'].map(suffix => {
    const path = join(dir, 'ADR Note' + suffix);
    files.push(path);
    writeFileSync(path, suffix);
    return { name: 'ADR.Note' + suffix, state: 'uploaded', digest: 'sha256:' + createHash('sha256').update(suffix).digest('hex') };
  });
  const draft = { id: 42, tag_name: tag, draft: true, target_commitish: sha, assets };
  const gh = (...args) => {
    calls.push(args);
    const [command, path] = args;
    if (command === 'release') {
      assert.deepEqual(args.slice(1, 8), ['create', tag, ...files, '--draft']);
      assert.equal(args.includes('--prerelease'), !stable);
      return '';
    }
    assert.equal(command, 'api');
    if (args.includes('--paginate')) return args.at(-1) === '.[].tag_name' ? 'personal-v1.0.9' : '42';
    if (path.includes('matching-refs')) return failure === 'tag' ? JSON.stringify([{ ref: 'refs/tags/' + tag }]) : '[]';
    if (path.endsWith('/heads/main')) return JSON.stringify({ object: { sha: failure === 'moved' || (failure === 'moved during upload' && calls.some(call => call[1] === 'create')) ? 'b'.repeat(40) : sha } });
    if (path.endsWith('/tags/' + tag)) return JSON.stringify({ object: { sha } });
    if (path.endsWith('/latest')) return '{"id":42}';
    assert.ok(path.endsWith('/releases/42'));
    if (args.includes('PATCH')) {
      assert.deepEqual(args.slice(2), ['--method', 'PATCH', '-F', 'draft=false', '-F', 'prerelease=' + !stable, '-f', 'make_latest=' + stable]);
      return JSON.stringify({ ...draft, draft: false, prerelease: !stable });
    }
    if (failure === 'digest') draft.assets[0].digest = 'sha256:altered';
    if (failure === 'pair') draft.assets[1].name = 'different.exe.sig';
    return JSON.stringify(draft);
  };
  return { calls, run: () => publish({ channel, version: '1.0.10', sha, files, gh }) };
}

for (const channel of ['stable', 'preview']) {
  test(channel + ' publishes only the checked draft with the correct Latest policy', async t => {
    const { calls, run } = fixture(t, channel);
    await run();
    assert.equal(calls.filter(args => args.includes('PATCH')).length, 1);
    assert.equal(calls.some(args => args[1].endsWith('/latest')), channel === 'stable');
  });
}
for (const [failure, reason] of [['tag', /Tag already exists/], ['moved', /main moved/], ['moved during upload', /main moved/], ['digest', /digest changed/], ['pair', /uploaded/]]) {
  test('stop before publication and preserve existing files on ' + failure, async t => {
    const { calls, run } = fixture(t, 'stable', failure);
    await assert.rejects(run, reason);
    assert.ok(!calls.some(args => args.includes('PATCH') || args.includes('DELETE')));
    assert.equal(calls.some(args => args.includes('create')), !['tag', 'moved'].includes(failure));
  });
}
