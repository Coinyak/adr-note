// 문서 검사: README 버전 하드코딩 금지 + 내부 링크 존재 확인.
// 새 의존성 없이 Node만으로 실행한다. `node scripts/check-docs.mjs`
// 버전 일치(package.json / Cargo.toml / tauri.conf.json / tauriBridge)는
// 이미 `npm run verify -- frontend`가 `.github/check-release-version.mjs`로
// 검사하므로 여기서 중복 검사하지 않는다.
import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';

import { pathToFileURL } from 'node:url';

export const linkPattern = /\[[^\]]*\]\(([^)\s]+)\)/g;

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) checkDocs();

function checkDocs() {
  const root = process.cwd();
  const docs = [
    'README.md', 'README.en.md', 'CHANGELOG.md', 'CONTRIBUTING.md',
    'docs/development-wiki/index.md', 'docs/development-wiki/algorithm.md', 'docs/development-wiki/workspace.md',
    'docs/development-wiki/guideline-map.md',
  ];
  const failures = [];

  const version = JSON.parse(readFileSync(resolve(root, 'package.json'), 'utf8')).version;

  // 1. README에는 버전 숫자를 하드코딩하지 않는다. 버전은 동적 배지와
  //    Releases 링크, CHANGELOG.md로만 알린다.
  for (const file of ['README.md', 'README.en.md']) {
    const text = readFileSync(resolve(root, file), 'utf8');
    if (text.includes(version)) {
      failures.push(`${file}에 버전 ${version}이 하드코딩되어 있다. 동적 배지와 Releases 링크로 바꿔라.`);
    }
  }

  // 2. CHANGELOG.md에는 Unreleased 절이 있어야 한다.
  const changelog = readFileSync(resolve(root, 'CHANGELOG.md'), 'utf8');
  if (!/^## \[Unreleased\]/m.test(changelog)) {
    failures.push('CHANGELOG.md에 `## [Unreleased]` 절이 없다.');
  }

  // 3. 상대 경로 마크다운 링크가 가리키는 파일이 있어야 한다.
  //    외부 링크(http/https)와 앵커만 있는 링크는 검사하지 않는다.
  for (const file of docs) {
    const text = readFileSync(resolve(root, file), 'utf8');
    for (const match of text.matchAll(linkPattern)) {
      const raw = match[1].trim();
      if (/^(https?:|mailto:|#)/.test(raw)) continue;
      const target = raw.split('#')[0];
      if (!target) continue;
      const targetPath = resolve(dirname(resolve(root, file)), target);
      if (!existsSync(targetPath)) {
        failures.push(`${file}의 링크 \`${raw}\`가 가리키는 파일이 없다.`);
      }
    }
  }

  if (failures.length) {
    console.error(`문서 검사 실패 (${failures.length}건):\n${failures.map((f) => `- ${f}`).join('\n')}`);
    process.exitCode = 1;
  } else {
    console.log(`문서 검사 통과: ${docs.join(', ')} (버전 ${version} 하드코딩 없음, 내부 링크 존재)`);
  }
}
