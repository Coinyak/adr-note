// 제품 코드의 정규식과 유니코드 정규화 위치를 그때그때 뽑는다. 결과는 저장하지 않고, 알려 줄 뿐 막지 않는다.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const FORMS = new Set(['NFC', 'NFD', 'NFKC', 'NFKD']);
const ROOTS = ['src', 'src-tauri/src'];
const MODULE = '(모듈)';
const LIMIT = 100;

const git = (...args) => execFileSync('git', args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'ignore'] });
const names = (...args) => git(...args).split('\0').filter(Boolean);
const oneLine = (text) => text.split('\n').map((line) => line.trim()).join(' ');

function isProduct(file) {
  if (file.startsWith('src-tauri/src/')) return file.endsWith('.rs');
  return file.startsWith('src/') && ['.ts', '.tsx', '.mjs'].includes(path.posix.extname(file))
    && !file.startsWith('src/__tests__/') && !file.includes('.test.') && file !== 'src/testSetup.ts';
}

function enclosingName(node) {
  for (let parent = node.parent; parent; parent = parent.parent) {
    if ((ts.isFunctionDeclaration(parent) || ts.isMethodDeclaration(parent)) && parent.name) return parent.name.getText();
    if (ts.isArrowFunction(parent) || ts.isFunctionExpression(parent)) {
      const owner = parent.parent;
      if (ts.isVariableDeclaration(owner) || ts.isPropertyAssignment(owner)) return owner.name.getText();
    }
    // 파일 맨 위에 선언한 상수는 그 이름으로 부른다.
    if (ts.isVariableDeclaration(parent) && ts.isSourceFile(parent.parent?.parent?.parent ?? parent)) return parent.name.getText();
  }
  return MODULE;
}

function kindOf(node) {
  if (ts.isRegularExpressionLiteral(node)) return 'regex';
  if (!ts.isNewExpression(node) && !ts.isCallExpression(node)) return null;
  const callee = node.expression;
  if (ts.isIdentifier(callee) && callee.text === 'RegExp') return 'regexp';
  if (!ts.isPropertyAccessExpression(callee) || callee.name.text !== 'normalize') return null;
  const [form] = node.arguments ?? [];
  return !form || (ts.isStringLiteral(form) && FORMS.has(form.text)) ? 'normalize' : null;
}

function scanRust(file, source) {
  const found = [];
  let fn = MODULE;
  const lines = source.split('\n').map((line) => line.trim());
  lines.forEach((line, index) => {
    if (line.startsWith('//')) return;
    const declared = line.startsWith('fn ') ? line.slice(3) : line.split(' fn ')[1];
    if (declared) fn = declared.split('(')[0].split('<')[0];
    if (!line.includes('Regex::new')) return;
    // 패턴이 다음 줄에 있으면 함께 적어야 패턴 변경이 보인다.
    const text = line.endsWith('(') ? `${line}${lines[index + 1] ?? ''}` : line;
    found.push({ file, fn, kind: 'rust', text });
  });
  return found;
}

export function scanPatterns(file, source) {
  if (file.endsWith('.rs')) return scanRust(file, source);
  const kind = file.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
  const ast = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, kind);
  const found = [];
  const visit = (node) => {
    const type = kindOf(node);
    if (type) found.push({ file, fn: enclosingName(node), kind: type, text: oneLine(node.getText(ast)) });
    ts.forEachChild(node, visit);
  };
  visit(ast);
  return found;
}

/** 파일·함수·원문이 같으면 같은 항목이다. 줄만 옮긴 것은 변화로 세지 않는다. */
export function diffPatterns(before, after) {
  const key = (item) => JSON.stringify([item.file, item.fn, item.text]);
  const subtract = (items, others) => {
    const left = new Map();
    for (const other of others) left.set(key(other), (left.get(key(other)) ?? 0) + 1);
    return items.filter((item) => {
      const count = left.get(key(item)) ?? 0;
      if (count) left.set(key(item), count - 1);
      return !count;
    });
  };
  return { added: subtract(after, before), removed: subtract(before, after) };
}

const readCurrent = (file) => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '');

/** base와의 분기점부터 지금 작업 트리까지. 바뀐 파일만 읽는다. */
export function changesSince(base) {
  const from = git('merge-base', base, 'HEAD').trim();
  const changed = names('diff', '--name-only', '--no-renames', '-z', from, '--', ...ROOTS);
  const untracked = names('ls-files', '-z', '--others', '--exclude-standard', '--', ...ROOTS);
  const existed = new Set(names('ls-tree', '-r', '--name-only', '-z', from, '--', ...ROOTS));
  const files = [...new Set([...changed, ...untracked])].filter(isProduct);
  const before = files.filter((file) => existed.has(file)).flatMap((file) => scanPatterns(file, git('show', `${from}:${file}`)));
  const after = files.flatMap((file) => scanPatterns(file, readCurrent(file)));
  return { from, ...diffPatterns(before, after) };
}

function formatChanges({ from, added, removed }) {
  const section = (title, items) => {
    if (!items.length) return [];
    const rows = items.slice(0, LIMIT).map((item) => `    ${item.file} :: ${item.fn} :: ${item.text}`);
    if (items.length > LIMIT) rows.push(`    … 외 ${items.length - LIMIT}건`);
    return ['', `### ${title} ${items.length}건`, '', ...rows];
  };
  return [
    `## 정규식·정규화 변화 (기준 ${from.slice(0, 12)})`,
    '',
    `추가 ${added.length}건, 삭제 ${removed.length}건. 알림이며 검사 결과에는 영향이 없습니다. 상수나 목록을 바꿔 RegExp로 조립한 패턴의 내용 변화는 세지 않습니다.`,
    ...section('추가', added),
    ...section('삭제', removed),
    '',
  ].join('\n');
}

/** PR의 CI에서만 작업 요약에 덧붙인다. 어떤 실패도 검사를 멈추지 않는다. */
export function reportToJobSummary() {
  const { GITHUB_STEP_SUMMARY: summary, GITHUB_BASE_REF: base } = process.env;
  if (!summary || !base) return;
  try {
    fs.appendFileSync(summary, formatChanges(changesSince(`origin/${base}`)));
  } catch (error) {
    console.warn(`정규화 지도 요약을 건너뜁니다: ${error.message}`);
  }
}

function formatOverview(items) {
  const files = new Map();
  for (const item of items) {
    const count = files.get(item.file) ?? { regex: 0, regexp: 0, normalize: 0, rust: 0 };
    count[item.kind] += 1;
    files.set(item.file, count);
  }
  const show = (count) => Object.entries(count).filter(([, n]) => n).map(([kind, n]) => `${kind} ${n}`).join(', ');
  return [...[...files].map(([file, count]) => `${file}: ${show(count)}`), `합계 ${files.size}개 파일, ${items.length}곳`].join('\n');
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [argument] = process.argv.slice(2);
  if (argument && argument !== '--list') {
    console.log(formatChanges(changesSince(argument)));
  } else {
    const items = names('ls-files', '-z', '--cached', '--others', '--exclude-standard', '--', ...ROOTS)
      .filter(isProduct).flatMap((file) => scanPatterns(file, readCurrent(file)));
    console.log(argument ? items.map((item) => `${item.file} :: ${item.fn} :: ${item.text}`).join('\n') : formatOverview(items));
  }
}
