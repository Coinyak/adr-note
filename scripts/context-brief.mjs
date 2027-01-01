import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { areas, evidenceTitles, validateArea, wikiPath, wikiRows } from './areas.mjs';
import { linkPattern } from './check-docs.mjs';

function state() {
  const git = (...args) => execFileSync('git', args, { windowsHide: true, encoding: 'utf8' }).trim();
  try {
    return git('rev-parse', '--short', 'HEAD') + (git('status', '--porcelain') ? ' · 미커밋 변경 있음' : ' · 변경 없음');
  } catch {
    return 'SHA·작업본 확인 불가';
  }
}

function links(text) {
  const paths = [];
  for (const [, url] of text.matchAll(linkPattern)) {
    if (!url.startsWith('../../')) continue;
    paths.push(path.posix.join(path.posix.dirname(wikiPath), url.split('#')[0]));
  }
  return paths;
}

function describe(row, exists, primary) {
  const { cell, entry, first } = row;
  const files = links(cell);
  const missing = files.filter(file => !exists(file));
  const [file] = links(entry);
  const explicit = entry.startsWith('진입 ') && file && exists(file);
  const code = files.filter(file => !file.includes('/__tests__/') && !file.includes('/tests/'));
  const out = ['[' + row.owners.join('/') + '] ' + row.title];
  if (explicit) out.push(entry.replaceAll('../../', ''));
  else out.push(code.length ? '함수 미지정 · ' + code.slice(0, 2).join(', ') : '코드 링크 없음(추측 생략)');
  if (missing.length) out.push('끊어진 연결: ' + missing.join(', '));
  const tests = links(first).filter(exists);
  if (primary && explicit && first.startsWith('첫 검사 ') && !missing.length) {
    const js = tests.filter(file => file.includes('.test.') && !file.endsWith('.rs'));
    if (js.length) out.push('첫 검사 · npx vitest run ' + js.slice(0, 2).join(' '));
    if (first.includes('`')) out.push('첫 검사 · ' + first.split('`')[1]);
  } else if (tests.length && explicit && !primary) {
    out.push('관련 검사 · ' + tests.slice(0, 2).join(', '));
  } else if (primary) out.push('첫 검사 미지정 · ' + wikiPath + ' 해당 행 참조');
  const rust = files.filter(file => file.endsWith('.rs') && file.includes('/tests/') && exists(file));
  if (rust.length) out.push('Rust · ' + rust.join(', '));
  return out.join('\n  ');
}

export function contextBrief(name, keywords = [], {
  wiki = fs.readFileSync(wikiPath, 'utf8'), registry = areas, exists = fs.existsSync,
} = {}) {
  const area = validateArea(name, registry, exists, wiki);
  const titles = evidenceTitles(area);
  const terms = keywords.map(k => k.trim().toLowerCase()).filter(Boolean);
  const phrase = terms.join(' ');
  const rows = [];
  for (const [title, line] of wikiRows(wiki)) {
    const local = titles.includes(title);
    const owners = Object.keys(registry).filter(k => evidenceTitles(registry[k]).includes(title));
    const text = line.toLowerCase();
    const exact = phrase && text.includes(phrase);
    const matches = terms.filter(t => t.length > 1 || terms.length === 1).filter(t => text.includes(t));
    const heading = matches.some(t => title.toLowerCase().includes(t));
    if (!owners.length || (!phrase && !local) || (phrase && !exact && !matches.length)) continue;
    const cell = line.split(' | ').at(-1);
    const [entry, first = ''] = cell.split(' · ');
    const direct = entry.startsWith('진입 ') && matches.some(t => entry.toLowerCase().includes(t));
    if (!local && !direct && !(heading && exact)) continue;
    rows.push({ title, cell, entry, first, owners, local, relevant: heading || direct, score: [
      Number(heading), Number(Boolean(exact)), matches.length,
      Number(direct), Number(local), -titles.indexOf(title),
    ] });
  }
  if (!rows.some(row => row.local)) throw Error('No ' + name + ' row contains: ' + keywords.join(', ') + '\n' + titles.join(', '));
  rows.sort((a, b) => {
    for (const [i, value] of a.score.entries()) if (value !== b.score[i]) return b.score[i] - value;
    return 0;
  });
  const selected = phrase ? rows.slice(0, 3) : [rows.find(r => r.title === titles[0])];
  const args = keywords.map(k => k.includes(' ') ? JSON.stringify(k) : k);
  return [
    state() + ' · 이 명령은 검사를 실행하지 않음',
    '직접 일치 ' + rows.filter(r => r.local).length + '건 · 다른 영역 ' + rows.filter(r => !r.local).length + '건',
    ...selected.map((row, i) => (i ? '관련 후보 ' : '') + describe(row, exists, i === 0 && row.relevant)),
    '영역 기본 검사 · npm run verify -- quick ' + name,
    '원문·전체 검사 · ' + ['npm run verify -- context --full', name, ...args].join(' '),
    '나머지 영역 행 · ' + titles.filter(t => !selected.some(r => r.title === t)).join(', '),
  ].join('\n');
}
