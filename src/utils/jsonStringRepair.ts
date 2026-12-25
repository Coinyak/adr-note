const CURRENCY_RANGE_RE = /^\$\d[\d,.]*(?:\s|\\n(?![a-z]+\$))/;

/**
 * JSON 문자열 안의 줄바꿈·탭과 `$\mu$g`처럼 JSON에 없는 역슬래시를 복구한다.
 * 화폐 금액(`$100\nnext $200`) 사이는 수식으로 오인하지 않고, 수식 안의 명령(`\nu`·`\text`·`\beta`·`\times`)만 보존한다.
 */
export function repairJsonStrings(raw: string): string {
  const input = raw.replace(/\$(?:\\.|[^$"\\\n])+\$/g, (math) => (
    CURRENCY_RANGE_RE.test(math) ? math : math.replace(/\\\\|\\(?=[a-z]{2})/gi, '\\\\')
  ));
  let out = '';
  let inString = false;
  let escaped = false;
  for (let i = 0; i < input.length; i += 1) {
    const ch = input[i];
    if (escaped) {
      const known = ch === 'u' ? /^[\da-f]{4}/i.test(input.slice(i + 1, i + 5)) : '"\\/bfnrt'.includes(ch);
      out += known ? ch : `\\${ch}`;
      escaped = false;
      continue;
    }
    if (ch === '\\') {
      out += ch;
      if (inString) escaped = true;
      continue;
    }
    if (ch === '"') {
      inString = !inString;
      out += ch;
      continue;
    }
    if (inString) {
      if (ch === '\n') {
        out += '\\n';
        continue;
      }
      if (ch === '\r') {
        out += '\\r';
        continue;
      }
      if (ch === '\t') {
        out += '\\t';
        continue;
      }
    }
    out += ch;
  }
  return out;
}
