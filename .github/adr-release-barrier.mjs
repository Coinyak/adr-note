import { pathToFileURL } from 'node:url';
import { setTimeout } from 'node:timers/promises';

const publisher = 'windows-installed-app (exe, fresh)';
const required = ['test-and-lint', 'browser-ui', 'build-installers', 'windows-installed-app (exe, upgrade)', 'windows-installed-app (msi, fresh)', 'windows-installed-app (msi, upgrade)'];

// A missing peer can still be queued; a missing/ambiguous publisher cannot be trusted.
export function assessJobs(jobs) {
  const own = jobs.filter(job => job.name === publisher);
  if (own.length !== 1 || own[0].status !== 'in_progress' || own[0].conclusion != null) return 'failed';
  let pending = false;
  for (const name of required) {
    const matches = jobs.filter(job => job.name === name);
    if (matches.length > 1) return 'failed';
    if (!matches.length || matches[0].status !== 'completed') { pending = true; continue; }
    if (matches[0].conclusion !== 'success') return 'failed';
  }
  return pending ? 'waiting' : 'ready';
}

async function main() {
  const { GH_TOKEN, GITHUB_API_URL, GITHUB_REPOSITORY, GITHUB_RUN_ID, GITHUB_RUN_ATTEMPT, GITHUB_SHA, GITHUB_REF, GITHUB_EVENT_NAME } = process.env;
  if (!GH_TOKEN || !GITHUB_API_URL || !/^[\w.-]+\/[\w.-]+$/.test(GITHUB_REPOSITORY ?? '') || !/^\d+$/.test(GITHUB_RUN_ID ?? '') || !/^\d+$/.test(GITHUB_RUN_ATTEMPT ?? '') || !/^[a-f0-9]{40}$/i.test(GITHUB_SHA ?? '') || GITHUB_REF !== 'refs/heads/main' || GITHUB_EVENT_NAME !== 'workflow_dispatch') throw new Error('Missing or invalid trusted run metadata');
  const root = `${GITHUB_API_URL}/repos/${GITHUB_REPOSITORY}`;
  const get = async path => {
    const response = await fetch(root + path, { headers: { Authorization: `Bearer ${GH_TOKEN}`, Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28' }, signal: AbortSignal.timeout(15000) });
    if (!response.ok) throw new Error(`GitHub API returned ${response.status}`);
    return response.json();
  };
  const deadline = Date.now() + 15 * 60 * 1000;
  for (;;) {
    const jobs = [];
    for (let page = 1; ; page++) {
      const data = await get(`/actions/runs/${GITHUB_RUN_ID}/attempts/${GITHUB_RUN_ATTEMPT}/jobs?per_page=100&page=${page}`);
      if (!Array.isArray(data.jobs)) throw new Error('Invalid job response');
      jobs.push(...data.jobs);
      if (data.jobs.length < 100) break;
      if (page >= 20) throw new Error('Too many jobs');
    }
    const verdict = assessJobs(jobs);
    if (verdict === 'failed') throw new Error('A required job failed or the publisher is ambiguous');
    if (verdict === 'ready') {
      const mainRef = await get('/git/ref/heads/main');
      if (mainRef.object?.sha !== GITHUB_SHA) throw new Error('main moved since this workflow started');
      console.log('All required jobs in this run attempt passed; main still matches the build');
      return;
    }
    if (Date.now() >= deadline) throw new Error('Timed out waiting for required jobs in this run attempt');
    await setTimeout(10000);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(error => { console.error(`::error::${error.message}`); process.exitCode = 1; });
}
