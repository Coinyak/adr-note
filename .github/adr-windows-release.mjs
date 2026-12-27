import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';

// Existing clients select the highest personal-vX.Y.Z, even for GitHub pre-releases.
const versionPattern = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;

export function releasePlan(channel, version, existing) {
  assert.ok(['stable', 'preview'].includes(channel), 'Select stable or preview');
  assert.match(version, versionPattern);
  const stable = channel === 'stable';
  const tag = (stable ? 'personal-v' : 'preview-v') + version;
  assert.ok(!existing.includes(tag), 'Release or draft already exists');
  if (stable) {
    for (const oldTag of existing.filter(name => name.startsWith('personal-v'))) {
      const old = oldTag.slice('personal-v'.length);
      if (versionPattern.test(old)) {
        assert.ok(version.localeCompare(old, 'en', { numeric: true }) > 0, 'Update version must increase');
      }
    }
  }
  return { tag, stable };
}

function hashes(files) {
  const result = new Map();
  for (const suffix of ['-setup.exe', '.msi']) {
    const installers = files.filter(path => path.endsWith(suffix));
    assert.equal(installers.length, 1, 'Expected one installer for ' + suffix);
    for (const extra of ['', '.sig']) {
      const path = installers[0] + extra;
      const bytes = readFileSync(path);
      assert.ok(bytes.length > 0 && bytes.length <= (extra ? 8192 : 512 * 1024 * 1024), 'Invalid update asset size');
      result.set(suffix + extra, 'sha256:' + createHash('sha256').update(bytes).digest('hex'));
    }
  }
  assert.equal(files.length, result.size, 'Unexpected Windows assets');
  return result;
}

// GitHub can replace spaces in asset names. Check the served pairs and their bytes.
function checkAssets(assets, expected) {
  assert.equal(assets.length, 4);
  for (const suffix of ['-setup.exe', '.msi']) {
    const name = assets.find(asset => asset.name.endsWith(suffix))?.name;
    assert.ok(name, 'Missing installer ' + suffix);
    for (const extra of ['', '.sig']) {
      const asset = assets.find(item => item.name === name + extra);
      assert.equal(asset?.state, 'uploaded');
      assert.equal(asset.digest, expected.get(suffix + extra), 'Uploaded asset digest changed');
    }
  }
}

export async function publish({ channel, version, sha, files, gh }) {
  const repo = 'repos/{owner}/{repo}';
  const releases = repo + '/releases';
  const api = (...args) => JSON.parse(gh('api', ...args));
  const list = query => gh('api', releases + '?per_page=100', '--paginate', '--jq', query).split(/\r?\n/).filter(Boolean);
  const { tag, stable } = releasePlan(channel, version, list('.[].tag_name'));
  const refs = api(repo + '/git/matching-refs/tags/' + tag);
  assert.ok(!refs.some(item => item.ref === 'refs/tags/' + tag), 'Tag already exists');
  const expected = hashes(files);
  const checkMain = () => assert.equal(api(repo + '/git/ref/heads/main').object.sha, sha, 'main moved before publication');
  // Merges do not cancel this run, so stop before a stale draft blocks the next attempt at this version.
  checkMain();
  const title = 'ADR Note ' + version + (stable ? '' : ' (Preview)');
  const notes = stable ? 'Windows 정식 업데이트입니다.' : 'Windows 시험판입니다. 자동 업데이트 대상에서 제외됩니다.';
  gh('release', 'create', tag, ...files, '--draft', ...(stable ? [] : ['--prerelease']), '--target', sha, '--title', title, '--notes', notes);
  const ids = list(`.[] | select(.tag_name == "${tag}") | .id`);
  assert.equal(ids.length, 1, 'Cannot identify a unique draft');
  assert.match(ids[0], /^\d+$/);
  const path = releases + '/' + ids[0];
  const draft = api(path);
  assert.ok(draft.draft && draft.tag_name === tag && draft.target_commitish === sha, 'Draft mismatch');
  checkAssets(draft.assets, expected);
  checkMain();
  const published = api(path, '--method', 'PATCH', '-F', 'draft=false', '-F', 'prerelease=' + !stable, '-f', 'make_latest=' + stable);
  assert.equal(published.draft, false);
  assert.equal(published.prerelease, !stable);
  assert.equal(published.tag_name, tag);
  checkAssets(published.assets, expected);
  assert.equal(api(repo + '/git/ref/tags/' + tag).object.sha, sha);
  if (stable) {
    for (let attempt = 0; attempt < 6; attempt++) {
      if (api(releases + '/latest').id === draft.id) return;
      await setTimeout(2000);
    }
    throw new Error('Published release is not Latest. Inspect the release before retrying.');
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [channel, directory] = process.argv.slice(2);
  const { GITHUB_EVENT_NAME, GITHUB_REF, GITHUB_SHA: sha, GITHUB_REPOSITORY } = process.env;
  assert.equal(GITHUB_EVENT_NAME, 'workflow_dispatch');
  assert.equal(GITHUB_REF, 'refs/heads/main');
  assert.match(sha, /^[a-f0-9]{40}$/);
  const { version } = JSON.parse(readFileSync('package.json', 'utf8'));
  execFileSync(process.execPath, ['.github/check-release-version.mjs', 'v' + version], { stdio: 'inherit' });
  const files = readdirSync(directory, { recursive: true })
    .filter(path => /\.(exe|msi)(\.sig)?$/.test(path)).map(path => join(directory, path));
  const gh = (...args) => execFileSync('gh', args, {
    encoding: 'utf8', env: { ...process.env, GH_REPO: GITHUB_REPOSITORY },
  }).trim();
  await publish({ channel, version, sha, files, gh });
}
