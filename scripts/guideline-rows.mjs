import fs from 'node:fs';

export const guidelinePath = 'docs/development-wiki/guideline-map.md';
const HEADING = ['공식 기준', '앱의 선택', '지금 앱'];

/** 공식 지침 대조표의 행. 번호(D·R·J·K와 숫자)로 시작하는 줄만 읽는다. */
export function guidelineRows(map = fs.readFileSync(guidelinePath, 'utf8')) {
  return map.split(/\r?\n/).filter((line) => /^\| [DRJK]\d+ \|/.test(line)).map((line) => {
    const [id, title, ...cells] = line.slice(2, -2).split(' | ');
    return { id, title, cells };
  });
}

/**
 * 위키를 찾을 때 공식 기준도 함께 보여 준다. 대조표를 따로 열어야 하면 있는 줄 모르고 지시문을 고친다.
 * 칸 이름이 맞는 행을 먼저 싣고, 넘치는 행은 번호와 이름만 남긴다. 맞는 행이 없으면 빈 문자열이다.
 */
export function guidelineBrief(keywords = [], rows = guidelineRows(), limit = 3) {
  const terms = keywords.map((keyword) => keyword.trim().toLowerCase()).filter((term) => term.length > 1);
  const count = (text) => terms.filter((term) => text.toLowerCase().includes(term)).length;
  const found = rows.map((row) => ({ ...row, inTitle: count(row.title), all: count([row.title, ...row.cells].join(' ')) }))
    .filter((row) => row.all)
    .sort((a, b) => b.inTitle - a.inTitle || b.all - a.all);
  if (!found.length) return '';
  const rest = found.slice(limit);
  return [
    `# 공식 기준 (${guidelinePath})`,
    '각주 = 식약처 공고 제2023-057호 보고서식의 작성 요령 · 매뉴얼 = 의약품안전나라 이상사례 보고 매뉴얼 v3.1 · E2B = ICH E2B(R3) v5.03 · 용어 지침 = MedDRA 용어 선택 지침 R4.26',
    ...found.slice(0, limit).map(({ id, title, cells }) =>
      [`${id} ${title}`, ...HEADING.map((name, i) => `  ${name}: ${cells[i]}`)].join('\n')),
    ...(rest.length ? [`더 있음: ${rest.map(({ id, title }) => `${id} ${title}`).join(', ')}`] : []),
  ].join('\n');
}
