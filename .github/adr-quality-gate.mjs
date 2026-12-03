import { pathToFileURL } from 'node:url';

export function evaluateGate({ base, fork, linux, ui, build, windows }) {
  if (typeof base !== 'string' || !base.trim() || typeof fork !== 'boolean') return false;
  if (linux !== 'success' || ui !== 'success') return false;
  const required = ['main', 'codex/distribution-hardening'].includes(base);
  if (required) return !fork && build === 'success' && windows === 'success';
  return build === 'skipped' && windows === 'skipped';
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { BASE_BRANCH: base, IS_FORK: fork, LINUX_RESULT: linux, UI_RESULT: ui, BUILD_RESULT: build, WINDOWS_RESULT: windows } = process.env;
  const parsedFork = fork === 'true' ? true : fork === 'false' ? false : undefined;
  const ok = evaluateGate({ base, fork: parsedFork, linux, ui, build, windows });
  console.log(JSON.stringify({ base, fork, linux, ui, build, windows, ok }));
  if (!ok) process.exitCode = 1;
}
