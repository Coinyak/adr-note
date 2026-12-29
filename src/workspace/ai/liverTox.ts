import type { AdrCase, LiteratureItem } from '../../types/adr';
import { collectCaseLiteratureTargets } from '../../utils/drugQuery';

/** 조회한 근거의 이름 뒤에 앱이 붙인 출처. 상품명만 적힌 약도 여기에는 영문 성분명이 있다. */
const SOURCE_SUFFIX = / \((?:OpenFDA|PubMed|DailyMed)\)$/;

/**
 * 의심약의 NIH LiverTox 간독성 본문을 근거 항목으로 만든다. 자료는 앱에 들어 있고 `scripts/build-livertox.mjs`로 갱신한다.
 * 성분 이름이 자료의 약 이름과 같을 때만 쓴다. 이미 근거에 있으면 다시 만들지 않는다.
 */
export async function liverToxItems(caseItem: Pick<AdrCase, 'suspectRows' | 'evidence'>): Promise<LiteratureItem[]> {
  const names = new Set([
    ...collectCaseLiteratureTargets(caseItem).map(({ genericEn }) => genericEn ?? ''),
    ...caseItem.evidence.map(({ drug }) => (SOURCE_SUFFIX.test(drug) ? drug.replace(SOURCE_SUFFIX, '') : '')),
  ].map((name) => name.trim().toLowerCase()).filter(Boolean));
  if (names.size === 0) return [];
  const { default: chapters } = await import('../../data/livertox.json');
  return chapters.filter(({ name }) => names.has(name.toLowerCase())).map(({ id, name, text }) => ({
    drug: `${name} (LiverTox)`,
    role: '2순위 · NIH LiverTox',
    status: '외부 공신력 문헌 ✓',
    quote: text,
    sourceLabel: `${[`LiverTox (${name})`, ...text.split('\n').filter((line) => line.startsWith('Likelihood score'))].join(' · ')} ↗`,
    url: `https://www.ncbi.nlm.nih.gov/books/n/livertox/${encodeURIComponent(id)}/`,
  })).filter(({ url }) => !caseItem.evidence.some((item) => item.url === url));
}
