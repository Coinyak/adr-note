export type ProtectedSemanticKind = 'negation' | 'denial' | 'uncertainty' | 'recommendation';

interface SemanticMarkerDef {
  kind: ProtectedSemanticKind;
  label: string;
  re: RegExp;
}

/** 문체 변환이 임의로 없애거나 확정으로 바꿔서는 안 되는 의미 표지. */
export const PROTECTED_SEMANTIC_MARKERS: readonly SemanticMarkerDef[] = [
  {
    kind: 'negation',
    label: '부정',
    re: /없|않|아니|못하|못했|못함|못한|못할|말고|금지|말라|불가|미(?:투여|시행|확인|측정|기재|복용|관찰|실시|검출)/,
  },
  {
    kind: 'denial',
    label: '부인',
    re: /부인(?:함|한다|됨|되었|합니다|된다|하고|하며|하였|했)|부정(?:함|한다|됨|되었|합니다|하고|하였|했)/,
  },
  {
    kind: 'uncertainty',
    label: '추정·가능성',
    re: /추정|가능|여부|수\s*있|수\s*없|듯|미상|불명확|불확실|알\s*수\s*없|확인되지\s*않|어렵/,
  },
  {
    kind: 'recommendation',
    label: '권고·고려',
    re: /권고|권장|권유|고려|제안/,
  },
];

export function countProtectedSemanticMarkers(text: string, kind: ProtectedSemanticKind): number {
  const def = PROTECTED_SEMANTIC_MARKERS.find((item) => item.kind === kind);
  if (!def) return 0;
  const global = new RegExp(def.re.source, 'g');
  return text.match(global)?.length ?? 0;
}

export function protectedSemanticKinds(text: string): Set<ProtectedSemanticKind> {
  return new Set(
    PROTECTED_SEMANTIC_MARKERS
      .filter((item) => countProtectedSemanticMarkers(text, item.kind) > 0)
      .map((item) => item.kind),
  );
}

type EndingClass =
  | 'uncertainty'
  | 'recommendation'
  | 'confirmation'
  | 'assessment'
  | 'observation'
  | 'denial'
  | 'negation';

const ENDING_CLASS_DEFS: ReadonlyArray<{ cls: EndingClass; re: RegExp }> = [
  { cls: 'uncertainty', re: /추정|가능|여부/ },
  { cls: 'recommendation', re: /권고|권장|권유|고려|제안/ },
  { cls: 'confirmation', re: /확인|확정/ },
  { cls: 'assessment', re: /판단|평가|해석|사료/ },
  { cls: 'observation', re: /관찰|나타나|나타났|보인|보이/ },
  { cls: 'denial', re: /부인|부정/ },
  { cls: 'negation', re: /없|않|아니/ },
];

function classifyEndingText(text: string): EndingClass | null {
  return ENDING_CLASS_DEFS.find((item) => item.re.test(text))?.cls ?? null;
}

const TRAILING_CITATION_RE = /(?:\s*(?:\([^()]*\)|\[[^\[\]]*\]))+[.!?]?$/u;

/** 문장 끝의 '(근거: S1).'·'[S0001]' 같은 출처 표기를 서술어와 분리한다. */
function splitTrailingCitation(text: string): { body: string; citation: string } {
  const index = text.search(TRAILING_CITATION_RE);
  return index < 0 ? { body: text, citation: '' } : { body: text.slice(0, index), citation: text.slice(index) };
}

export function endsWithEnding(text: string, endingSuffix: string): boolean {
  const { body, citation } = splitTrailingCitation(text.trim());
  return text.trim().endsWith(endingSuffix)
    || (Boolean(citation) && `${body.replace(/[.!?]+$/u, '')}.`.endsWith(endingSuffix.replace(/[.!?]*$/u, '.')));
}

/** 마지막 서술어만 바꾸고 뒤의 출처 표기는 그대로 둔다. */
export function replaceFinalPredicate(text: string, ending: string): string {
  const { body, citation } = splitTrailingCitation(text);
  const next = /[.!?]$/u.test(citation) ? ending.replace(/[.!?]+$/u, '') : ending;
  return `${body.replace(/[가-힣]+[.!?]?$/u, next)}${citation}`;
}

/** 문장 끝 마지막 어절(서술어)을 추출한다. 보호 토큰·기호로 끝나면 빈 문자열이다. */
export function extractFinalPredicateWord(sentence: string): string {
  let core = sentence.trim();
  for (let i = 0; i < 4; i += 1) {
    const next = core
      .replace(/[.!?。]+$/u, '')
      .trimEnd()
      .replace(/(?:\([^()]*\)|\[[^\[\]]*\]|（[^（）]*）|["”’'」』\]]+)$/u, '')
      .trimEnd();
    if (next === core) break;
    core = next;
  }
  return core.match(/([가-힣]+)$/u)?.[1] ?? '';
}

/**
 * 마지막 문장의 서술어를 요청한 어미로 바꿔도 의미가 유지되는지 판정한다.
 * 부정·부인·추정·권고 표지가 사라지거나, 다른 의미 범주의 서술어로 덮어쓰면 거부한다.
 */
export function canRewriteFinalEndingWithSuffix(text: string, endingSuffix: string): boolean {
  const suffixCore = endingSuffix.replace(/[.!?]+$/u, '').trim();
  if (!suffixCore) return false;
  const predicate = extractFinalPredicateWord(text);
  if (!predicate) return false;
  const predicateMarkers = protectedSemanticKinds(predicate);
  const suffixMarkers = protectedSemanticKinds(suffixCore);
  if (
    predicateMarkers.size !== suffixMarkers.size ||
    Array.from(predicateMarkers).some((kind) => !suffixMarkers.has(kind))
  ) {
    return false;
  }
  const predicateClass = classifyEndingText(predicate);
  const suffixClass = classifyEndingText(suffixCore);
  return Boolean(predicateClass && suffixClass && predicateClass === suffixClass);
}
