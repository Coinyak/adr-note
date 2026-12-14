export interface FixDiffPart {
  text: string;
  changed: boolean;
}

const MAX_LCS_CELLS = 40_000;

function mergeParts(parts: FixDiffPart[]): FixDiffPart[] {
  const merged: FixDiffPart[] = [];
  for (const part of parts) {
    if (!part.text) continue;
    const prev = merged[merged.length - 1];
    if (prev && prev.changed === part.changed) {
      prev.text += part.text;
    } else {
      merged.push({ ...part });
    }
  }
  return merged;
}

/**
 * 원문과 수정 제안 문장에서 바뀐 단어·구절만 표시할 수 있도록 토큰 단위 차이를 계산한다.
 */
export function diffFixText(
  orig: string,
  sugg: string,
): { origParts: FixDiffPart[]; suggParts: FixDiffPart[] } {
  if (orig === sugg) {
    return {
      origParts: orig ? [{ text: orig, changed: false }] : [],
      suggParts: sugg ? [{ text: sugg, changed: false }] : [],
    };
  }

  const origTokens = orig.match(/\s+|\S+/g) ?? [];
  const suggTokens = sugg.match(/\s+|\S+/g) ?? [];

  let prefix = 0;
  while (
    prefix < origTokens.length &&
    prefix < suggTokens.length &&
    origTokens[prefix] === suggTokens[prefix]
  ) {
    prefix += 1;
  }

  let suffix = 0;
  while (
    suffix < origTokens.length - prefix &&
    suffix < suggTokens.length - prefix &&
    origTokens[origTokens.length - 1 - suffix] === suggTokens[suggTokens.length - 1 - suffix]
  ) {
    suffix += 1;
  }

  const origMid = origTokens.slice(prefix, origTokens.length - suffix);
  const suggMid = suggTokens.slice(prefix, suggTokens.length - suffix);

  const origMidParts: FixDiffPart[] = [];
  const suggMidParts: FixDiffPart[] = [];

  if (origMid.length * suggMid.length <= MAX_LCS_CELLS && origMid.length > 0 && suggMid.length > 0) {
    const m = origMid.length;
    const n = suggMid.length;
    const dp = Array.from({ length: m + 1 }, () => new Uint16Array(n + 1));
    for (let i = m - 1; i >= 0; i -= 1) {
      for (let j = n - 1; j >= 0; j -= 1) {
        dp[i][j] =
          origMid[i] === suggMid[j]
            ? dp[i + 1][j + 1] + 1
            : Math.max(dp[i + 1][j], dp[i][j + 1]);
      }
    }
    let i = 0;
    let j = 0;
    while (i < m && j < n) {
      if (origMid[i] === suggMid[j]) {
        origMidParts.push({ text: origMid[i], changed: false });
        suggMidParts.push({ text: suggMid[j], changed: false });
        i += 1;
        j += 1;
      } else if (dp[i + 1][j] >= dp[i][j + 1]) {
        origMidParts.push({ text: origMid[i], changed: true });
        i += 1;
      } else {
        suggMidParts.push({ text: suggMid[j], changed: true });
        j += 1;
      }
    }
    while (i < m) {
      origMidParts.push({ text: origMid[i], changed: true });
      i += 1;
    }
    while (j < n) {
      suggMidParts.push({ text: suggMid[j], changed: true });
      j += 1;
    }
  } else {
    for (const token of origMid) origMidParts.push({ text: token, changed: true });
    for (const token of suggMid) suggMidParts.push({ text: token, changed: true });
  }

  const prefixParts: FixDiffPart[] = prefix
    ? [{ text: origTokens.slice(0, prefix).join(''), changed: false }]
    : [];
  const suffixParts: FixDiffPart[] = suffix
    ? [{ text: origTokens.slice(origTokens.length - suffix).join(''), changed: false }]
    : [];

  return {
    origParts: mergeParts([...prefixParts, ...origMidParts, ...suffixParts]),
    suggParts: mergeParts([...prefixParts, ...suggMidParts, ...suffixParts]),
  };
}
