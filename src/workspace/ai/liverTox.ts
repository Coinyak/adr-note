import type { AdrCase, LiteratureItem } from '../../types/adr';
import { buildLiteratureTargetKey, collectCaseLiteratureTargets } from '../../utils/drugQuery';

/** 조회한 근거의 이름 뒤에 앱이 붙인 출처. 상품명만 적힌 약도 여기에는 영문 성분명이 있다. */
const SOURCE_SUFFIX = / \((?:OpenFDA|PubMed|DailyMed)\)$/;

type LiverToxCase = Pick<AdrCase, 'suspectRows' | 'evidence'>;

/** 의심약 표에서 LiverTox 조회 대상 성분을 모은다. 의심약이 비어 있으면 이전 근거로 되살리지 않는다. */
function liverToxLookupNames(caseItem: LiverToxCase): string[] {
  const targets = collectCaseLiteratureTargets({ suspectRows: caseItem.suspectRows });
  if (targets.length === 0) return [];
  const generics = targets.map(({ genericEn }) => genericEn ?? '');
  const fromEvidence = targets.some(({ genericEn }) => !genericEn)
    ? caseItem.evidence.map(({ drug }) => (SOURCE_SUFFIX.test(drug) ? drug.replace(SOURCE_SUFFIX, '') : ''))
    : [];
  return [...new Set([...generics, ...fromEvidence].map((name) => name.trim().toLowerCase()).filter(Boolean))];
}

function liverToxUrl(id: string): string {
  return `https://www.ncbi.nlm.nih.gov/books/n/livertox/${encodeURIComponent(id)}/`;
}

async function matchingLiverToxChapters(caseItem: LiverToxCase) {
  const names = new Set(liverToxLookupNames(caseItem));
  if (names.size === 0) return [];
  const { default: chapters } = await import('../../data/livertox.json');
  return chapters.filter(({ name }) => names.has(name.toLowerCase()));
}

/** 두 상태가 같은 의심약·근거 범위의 LiverTox 대상을 가리키는지 비교한다. */
export function sameLiverToxScope(left: LiverToxCase, right: LiverToxCase): boolean {
  const keyOf = (caseItem: LiverToxCase) => {
    const targets = collectCaseLiteratureTargets({ suspectRows: caseItem.suspectRows });
    if (targets.length === 0) return '';
    return JSON.stringify([
      [...new Set(targets.map((target) => buildLiteratureTargetKey(target)))].sort(),
      liverToxLookupNames(caseItem).sort(),
    ]);
  };
  return keyOf(left) === keyOf(right);
}

/** 현재 보고서의 약물에 해당하는 LiverTox URL과 원문 맵. 기존 인용을 추가 호출 없이 재사용할 때 쓴다. */
export async function validLiverToxMap(caseItem: LiverToxCase): Promise<Map<string, string>> {
  const chapters = await matchingLiverToxChapters(caseItem);
  return new Map(chapters.map(({ id, text }) => [liverToxUrl(id), text]));
}

/**
 * 의심약의 NIH LiverTox 간독성 본문을 근거 항목으로 만든다. 자료는 앱에 들어 있고 `scripts/build-livertox.mjs`로 갱신한다.
 * 성분 이름이 자료의 약 이름과 같을 때만 쓴다. 이미 근거에 있으면 다시 만들지 않는다.
 */
export async function liverToxItems(caseItem: LiverToxCase): Promise<LiteratureItem[]> {
  const chapters = await matchingLiverToxChapters(caseItem);
  return chapters.map(({ id, name, text }) => ({
    drug: `${name} (LiverTox)`,
    role: '2순위 · NIH LiverTox',
    status: '외부 공신력 문헌 ✓',
    quote: text,
    sourceLabel: `${[`LiverTox (${name})`, ...text.split('\n').filter((line) => line.startsWith('Likelihood score'))].join(' · ')} ↗`,
    url: liverToxUrl(id),
  })).filter(({ url }) => !caseItem.evidence.some((item) => item.url === url));
}
