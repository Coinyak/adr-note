import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * The single source of truth for file-size guardrails.
 * These numbers are the proposal for this repository; they are not a historical
 * agreement. Changing a limit requires updating this table and its tests.
 */
export const FILE_SIZE_POLICY = Object.freeze({
  product: Object.freeze({ warn: 500, limit: 600, label: '앱·도메인·훅·Rust·검사 스크립트' }),
  typesCss: Object.freeze({ warn: 500, limit: 800, label: '타입 전용 파일·CSS' }),
  test: Object.freeze({ warn: 500, limit: 800, label: '테스트 파일' }),
});

export const CHECKED_ROOTS = Object.freeze(['src/', 'src-tauri/src/', 'tests/', 'scripts/', '.github/']);

/** Narrow, documented exclusions. Generated output and dependencies only. */
export const EXCLUDED_PATHS = Object.freeze([
  { prefix: 'src-tauri/gen/', reason: 'Tauri generated schema' },
  { prefix: 'src-tauri/icons/', reason: 'binary application icons' },
  { prefix: 'src-tauri/target/', reason: 'Rust build output' },
  { prefix: 'node_modules/', reason: 'installed dependency' },
  { prefix: 'dist/', reason: 'Vite build output' },
  { prefix: 'coverage/', reason: 'coverage output' },
  { prefix: '.artifacts/', reason: 'local verification artifacts' },
  { prefix: 'windows-preview-', reason: 'existing local preview build' },
  { prefix: 'windows-release-', reason: 'existing local release build' },
  { suffix: '.generated.ts', reason: 'generated TypeScript' },
  { suffix: '.generated.tsx', reason: 'generated TypeScript' },
  { suffix: '.generated.mjs', reason: 'generated script' },
  { suffix: '.min.js', reason: 'minified dependency output' },
]);

const SOURCE_EXTENSIONS = new Set(['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs', '.rs', '.css']);
const TEST_FILE_RE = /(?:^|\/)(?:[^/]+\.(?:test|spec)\.[cm]?[jt]sx?|quality-check\.mjs|[^/]+-checks\.mjs)$/;
const TYPE_PATH_RE = /(?:^src\/types\/|(?:^|\/)types\.[cm]?[jt]sx?$|\.types\.[cm]?[jt]sx?$|\.d\.[cm]?[jt]s$)/;

export function normalizePath(filePath) {
  return filePath.replaceAll('\\', '/').replace(/^\.\//, '');
}

export function isExcludedPath(filePath) {
  const file = normalizePath(filePath);
  return EXCLUDED_PATHS.find(({ prefix, suffix }) =>
    (prefix ? file.startsWith(prefix) : false) || (suffix ? file.endsWith(suffix) : false));
}

/**
 * Physical line count including blank lines and comments. LF, CRLF, and a
 * missing final newline all produce the same count. An empty file is 0 lines.
 */
export function countPhysicalLines(text) {
  if (!text) return 0;
  const normalized = String(text).replace(/\r\n?/g, '\n');
  const lines = normalized.split('\n');
  if (lines[lines.length - 1] === '') lines.pop();
  return lines.length;
}

/** Classifies a path, or returns null when the file is outside the guarded roots. */
export function classifySourceFile(filePath) {
  const file = normalizePath(filePath);
  if (!CHECKED_ROOTS.some((root) => file.startsWith(root))) return null;
  if (isExcludedPath(file)) return null;
  const extension = path.posix.extname(file);
  if (!SOURCE_EXTENSIONS.has(extension)) return null;
  if (extension === '.rs') return { kind: 'product', ...FILE_SIZE_POLICY.product };
  if (extension === '.css') return { kind: 'typesCss', ...FILE_SIZE_POLICY.typesCss };
  if (TYPE_PATH_RE.test(file)) return { kind: 'typesCss', ...FILE_SIZE_POLICY.typesCss };
  const jsTs = ['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs'].includes(extension);
  if (jsTs && (file.startsWith('tests/') || /(?:^|\/)__tests__\//.test(file))) {
    return { kind: 'test', ...FILE_SIZE_POLICY.test };
  }
  if (TEST_FILE_RE.test(file)) return { kind: 'test', ...FILE_SIZE_POLICY.test };
  return { kind: 'product', ...FILE_SIZE_POLICY.product };
}

function git(repoRoot, args, options = {}) {
  const encoding = Object.prototype.hasOwnProperty.call(options, 'encoding') ? options.encoding : 'utf8';
  return execFileSync('git', args, {
    cwd: repoRoot,
    encoding,
    input: options.input,
    maxBuffer: 256 * 1024 * 1024,
    stdio: options.stdio ?? ['pipe', 'pipe', 'pipe'],
  });
}

function gitOrNull(repoRoot, args, options = {}) {
  try {
    return git(repoRoot, args, options);
  } catch {
    return null;
  }
}

function splitNull(value) {
  return String(value).split('\0').filter(Boolean);
}

function listTree(repoRoot, revision) {
  const output = gitOrNull(repoRoot, ['ls-tree', '-r', '--name-only', revision]);
  if (output === null) return null;
  return new Set(splitNull(output.replaceAll('\n', '\0')).map(normalizePath));
}

function listWorktreeFiles(repoRoot) {
  const tracked = splitNull(git(repoRoot, ['ls-files', '-z']));
  const untracked = splitNull(git(repoRoot, ['ls-files', '-z', '--others', '--exclude-standard']));
  return new Set([...tracked, ...untracked].map(normalizePath));
}

/**
 * Reads many `<revision>:<path>` blobs with one `git cat-file --batch` call.
 * Returns a Map spec -> Buffer (missing objects are absent).
 */
function readBlobs(repoRoot, specs) {
  const blobs = new Map();
  if (specs.length === 0) return blobs;
  const output = git(repoRoot, ['cat-file', '--batch'], {
    encoding: null,
    input: Buffer.from(`${specs.join('\n')}\n`, 'utf8'),
  });
  let offset = 0;
  for (const spec of specs) {
    const newline = output.indexOf(0x0a, offset);
    if (newline < 0) break;
    const header = output.subarray(offset, newline).toString('utf8');
    offset = newline + 1;
    if (header.endsWith(' missing') || header.endsWith(' ambiguous')) continue;
    const [, type, sizeText] = header.split(' ');
    if (type !== 'blob') continue;
    const size = Number(sizeText);
    if (!Number.isFinite(size)) continue;
    blobs.set(spec, output.subarray(offset, offset + size));
    offset += size + 1;
  }
  return blobs;
}

function contentHash(text) {
  return createHash('sha256').update(text.replace(/\r\n?/g, '\n')).digest('hex');
}

function parseNameStatus(output) {
  const tokens = splitNull(output);
  const entries = [];
  for (let index = 0; index < tokens.length;) {
    const status = tokens[index++];
    if (/^[RC]\d+$/.test(status)) {
      entries.push({ status: status[0], score: Number(status.slice(1)), oldPath: normalizePath(tokens[index++]), newPath: normalizePath(tokens[index++]) });
    } else if (status === 'A' || status === 'M' || status === 'D' || status === 'T') {
      entries.push({ status, oldPath: normalizePath(tokens[index]), newPath: normalizePath(tokens[index]) });
      index += 1;
    } else {
      index += 1;
    }
  }
  return entries;
}

function diffChanges(repoRoot, base, head) {
  const target = head ?? null;
  const args = ['diff', '--name-status', '-z', '-M', '-C', '--find-copies-harder', base, ...(target ? [target] : [])];
  return parseNameStatus(gitOrNull(repoRoot, args) ?? '');
}

function resolveBase(repoRoot, explicitBase) {
  const candidates = explicitBase
    ? [explicitBase]
    : [process.env.ADR_SIZE_BASE_SHA, process.env.GITHUB_BASE_SHA, process.env.GITHUB_EVENT_BEFORE]
      .filter((value) => value && !/^0+$/.test(value));
  if (candidates.length > 0) {
    const candidate = candidates[0];
    if (gitOrNull(repoRoot, ['rev-parse', '--verify', `${candidate}^{commit}`])) return candidate;
    gitOrNull(repoRoot, ['fetch', '--no-tags', '--quiet', 'origin', candidate]);
    if (gitOrNull(repoRoot, ['rev-parse', '--verify', `${candidate}^{commit}`])) return candidate;
    throw new Error(`기준 커밋 ${candidate}을(를) 찾지 못했습니다. Git 이력이 부족하면 \`git fetch origin ${candidate}\`를 실행하거나 --base에 사용 가능한 커밋을 지정하세요.`);
  }
  const mergeBase = gitOrNull(repoRoot, ['merge-base', 'origin/main', 'HEAD']);
  if (mergeBase) return mergeBase.trim();
  gitOrNull(repoRoot, ['fetch', '--no-tags', '--quiet', 'origin', 'main']);
  const fetchedBase = gitOrNull(repoRoot, ['merge-base', 'origin/main', 'HEAD']);
  if (fetchedBase) return fetchedBase.trim();
  const parent = gitOrNull(repoRoot, ['rev-parse', '--verify', 'HEAD^']);
  if (parent) return parent.trim();
  const emptyTree = git(repoRoot, ['hash-object', '-t', 'tree', '--stdin'], { input: '' }).trim();
  return emptyTree;
}

function displayPath(filePath) {
  return normalizePath(filePath);
}

function formatIssue(issue, base, mode) {
  return [
    `- ${displayPath(issue.path)} [${issue.kind}]`,
    `기준 ${base.slice(0, 12)}(${mode}) ${issue.baseLines}줄 → 현재 ${issue.currentLines}줄 (${issue.delta >= 0 ? '+' : ''}${issue.delta})`,
    `허용 상한 ${issue.cap}줄. ${issue.guidance}`,
  ].join(' ');
}

function guidanceFor(issue) {
  if (issue.reason === 'move-growth') {
    return '이동한 파일은 늘리지 마세요. 새 책임은 별도 모듈로 분리하고 기존 파일은 이동 전 크기를 유지하세요.';
  }
  if (issue.reason === 'copy-limit') {
    return '큰 파일을 복제해 상한을 피하지 마세요. 공통 책임만 작은 모듈로 추출하고 복제한 코드는 제거하세요.';
  }
  if (issue.reason === 'new-over-limit') {
    return `새 파일이 일반 상한 ${issue.cap}줄을 넘었습니다. 상태·화면·도메인·저장·외부 호출 경계로 나누세요.`;
  }
  return issue.baseLines > FILE_SIZE_POLICY.product.limit
    ? '기준 파일보다 커졌습니다. 줄어든 크기를 다음 기준으로 삼아 더 키우지 말고 독립 책임을 분리하세요.'
    : `일반 상한 ${FILE_SIZE_POLICY.product.limit}줄을 넘었습니다. 파일 종류에 맞는 상한과 분리 지침을 확인하세요.`;
}

/**
 * Checks physical line counts against the actual base tree. The base file's
 * size is the cap when it already exceeds the general limit; otherwise the
 * general limit applies. Renames of oversized files may not grow, and copies
 * of oversized files are rejected instead of resetting the ratchet.
 */
export function checkFileSizes({
  repoRoot = process.cwd(),
  base: explicitBase,
  head = null,
  mode = head ? 'pr-head' : 'local-worktree',
} = {}) {
  const requestedBase = resolveBase(repoRoot, explicitBase);
  // PR head reports use the real merge-base so later target-branch changes are
  // not mistaken for reversions. Merge-result checks use the exact base SHA.
  let base = requestedBase;
  if (head && mode !== 'merge-result') {
    const mergeBase = gitOrNull(repoRoot, ['merge-base', requestedBase, head]);
    if (!mergeBase) throw new Error(`기준 ${requestedBase}와 ${head}의 merge-base를 찾지 못했습니다.`);
    base = mergeBase.trim();
  }
  const baseFiles = listTree(repoRoot, base);
  if (!baseFiles) throw new Error(`기준 트리 ${base}를 읽지 못했습니다.`);
  const currentFiles = head ? listTree(repoRoot, head) : listWorktreeFiles(repoRoot);
  if (!currentFiles) throw new Error(`현재 트리 ${head ?? '작업 공간'}을 읽지 못했습니다.`);

  const classified = (files) => new Set([...files].filter((file) => classifySourceFile(file)));
  const baseSources = classified(baseFiles);
  const currentSources = classified(currentFiles);
  const changes = diffChanges(repoRoot, base, head);
  const renamedFrom = new Map(changes.filter((entry) => entry.status === 'R').map((entry) => [entry.newPath, entry.oldPath]));
  const copiedFrom = new Map(changes.filter((entry) => entry.status === 'C').map((entry) => [entry.newPath, entry.oldPath]));

  const currentContents = new Map();
  if (head) {
    const paths = [...currentSources];
    const blobs = readBlobs(repoRoot, paths.map((file) => `${head}:${file}`));
    for (const file of paths) {
      const blob = blobs.get(`${head}:${file}`);
      if (blob) currentContents.set(file, blob.toString('utf8'));
    }
  } else {
    for (const file of currentSources) {
      try {
        currentContents.set(file, fs.readFileSync(path.join(repoRoot, file), 'utf8'));
      } catch {
        currentSources.delete(file);
      }
    }
  }

  const samePathBase = [...currentSources].filter((file) => baseSources.has(file) && !renamedFrom.has(file));
  const moveSources = [...new Set([...renamedFrom.values(), ...copiedFrom.values()])].filter((file) => baseSources.has(file));
  const moveSourceSet = new Set(moveSources);
  const deletedSources = [...baseSources].filter((file) => !currentSources.has(file) && !moveSourceSet.has(file));
  const baseSpecs = [...new Set([...samePathBase, ...moveSources, ...deletedSources])].map((file) => `${base}:${file}`);
  const baseBlobs = readBlobs(repoRoot, baseSpecs);
  const baseText = (file) => {
    const blob = baseBlobs.get(`${base}:${file}`);
    return blob ? blob.toString('utf8') : null;
  };
  const baseLinesFor = (file) => {
    const text = baseText(file);
    return text === null ? null : countPhysicalLines(text);
  };

  const deletedLarge = new Map();
  for (const file of deletedSources) {
    const text = baseText(file);
    if (text === null) continue;
    const lines = countPhysicalLines(text);
    if (lines > FILE_SIZE_POLICY.product.limit) deletedLarge.set(contentHash(text), { file, lines });
  }

  const issues = [];
  const warnings = [];
  const seen = new Set();
  for (const file of currentSources) {
    const classification = classifySourceFile(file);
    const text = currentContents.get(file);
    if (!classification || text === undefined) continue;
    const currentLines = countPhysicalLines(text);
    let baseLines;
    let cap;
    let reason;
    const renamed = renamedFrom.get(file);
    const copied = copiedFrom.get(file);
    if (renamed) {
      const sourceKind = classifySourceFile(renamed);
      const sourceLimit = sourceKind?.limit ?? FILE_SIZE_POLICY.product.limit;
      // A rename must not move code into a laxer file type to unlock a larger cap.
      const effectiveLimit = sourceKind?.kind === classification.kind
        ? classification.limit
        : Math.min(classification.limit, sourceLimit);
      baseLines = baseLinesFor(renamed) ?? 0;
      cap = baseLines > effectiveLimit ? baseLines : effectiveLimit;
      reason = currentLines > cap ? 'move-growth' : null;
    } else if (copied) {
      baseLines = baseLinesFor(copied) ?? 0;
      cap = classification.limit;
      const copiedKind = classifySourceFile(copied);
      const copiedLimit = copiedKind?.limit ?? FILE_SIZE_POLICY.product.limit;
      reason = currentLines > classification.limit || baseLines > copiedLimit ? 'copy-limit' : null;
      if (reason === 'copy-limit') cap = Math.min(cap, baseLines > copiedLimit ? baseLines : cap);
    } else if (baseSources.has(file)) {
      baseLines = baseLinesFor(file) ?? 0;
      cap = baseLines > classification.limit ? baseLines : classification.limit;
      reason = currentLines > cap ? 'ratchet-growth' : null;
    } else {
      const moved = deletedLarge.get(contentHash(text));
      if (moved) {
        baseLines = moved.lines;
        cap = moved.lines;
        reason = null;
      } else {
        baseLines = 0;
        cap = classification.limit;
        reason = currentLines > cap ? 'new-over-limit' : null;
      }
    }
    if (reason) {
      const issue = { path: file, kind: classification.kind, reason, baseLines, currentLines, delta: currentLines - baseLines, cap };
      issues.push({ ...issue, guidance: guidanceFor(issue) });
    }
    if (currentLines >= classification.warn && currentLines > baseLines) {
      warnings.push({ path: file, kind: classification.kind, baseLines, currentLines, warn: classification.warn });
    }
    seen.add(file);
  }

  return {
    base,
    requestedBase,
    mode,
    checkedFiles: seen.size,
    violations: issues,
    warnings,
    formattedViolations: issues.map((issue) => formatIssue(issue, base, mode)),
    formattedWarnings: warnings.map((warning) =>
      `WARN ${displayPath(warning.path)} [${warning.kind}] ${warning.baseLines}줄 → ${warning.currentLines}줄: ` +
      `${warning.warn}줄 이상이며 커졌습니다. 책임 분리를 검토하고 PR에 전후 줄 수를 기록하세요.`),
  };
}

export function runFileSizeCli(argv = process.argv.slice(2)) {
  const args = { repoRoot: process.cwd(), base: undefined, head: null, mode: undefined };
  for (let index = 0; index < argv.length; index += 1) {
    const value = argv[index];
    if (value === '--base') args.base = argv[++index];
    else if (value === '--head') args.head = argv[++index];
    else if (value === '--repo') args.repoRoot = path.resolve(argv[++index]);
    else if (value === '--mode') args.mode = argv[++index];
    else throw new Error(`Unknown argument: ${value}`);
  }
  const report = checkFileSizes({
    repoRoot: args.repoRoot,
    base: args.base,
    head: args.head,
    mode: args.mode ?? (args.head ? 'pr-head' : 'local-worktree'),
  });
  for (const warning of report.formattedWarnings) console.warn(warning);
  console.log(`File size guard: ${report.checkedFiles} files checked against ${report.base.slice(0, 12)} (${report.mode}).`);
  if (report.violations.length > 0) {
    console.error(`File size guard failed (${report.violations.length} violation(s)):`);
    for (const violation of report.formattedViolations) console.error(violation);
    return 1;
  }
  console.log('File size guard passed.');
  return 0;
}

const isDirectRun = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isDirectRun) {
  try {
    process.exitCode = runFileSizeCli();
  } catch (error) {
    console.error(`File size guard failed: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  }
}
