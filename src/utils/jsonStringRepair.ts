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

interface JsonFrame {
  open: '{' | '[';
  /** 닫은 값까지의 키별 값. 같은 키가 다른 값으로 다시 나오는지 본다. */
  values: Map<string, string>;
  key?: string;
  valueStart: number;
}

const frame = (open: '{' | '['): JsonFrame => ({ open, values: new Map(), valueStart: 0 });

/** 객체에서 지금 값을 마감한다. 같은 키가 다른 값을 가지면 false. */
function closeValue(top: JsonFrame | undefined, out: string): boolean {
  if (top?.key === undefined) return true;
  let value = out.slice(top.valueStart).trim();
  try {
    value = JSON.stringify(JSON.parse(repairJsonStrings(value)));
  } catch {
    // 못 읽는 값은 글자 그대로 비교한다. 결과 전체의 JSON.parse가 다시 걸러낸다.
  }
  const previous = top.values.get(top.key);
  top.values.set(top.key, value);
  top.key = undefined;
  return previous === undefined || previous === value;
}

/**
 * 문자열 밖의 괄호만 순서대로 세어 어긋난 JSON을 바로잡는다. 값은 바꾸지 않는다.
 * 남는 닫는 괄호 하나를 버리거나 끝에 빠진 `}`를 붙인다.
 * 끊긴 답을 완성된 것처럼 만들지 않도록 문자열·배열·숫자에서 끊기면 null을 돌려준다.
 * 바로잡으면 같은 키의 다른 값 중 하나를 말없이 고르게 되는 답은 false(읽지 않음)다.
 */
export function repairJsonBrackets(raw: string): string | false | null {
  const stack: JsonFrame[] = [];
  let out = '';
  let edited = false;
  let conflict = false;
  for (let i = 0; i < raw.length; i += 1) {
    const ch = raw[i];
    const top: JsonFrame | undefined = stack[stack.length - 1];
    if (ch === '"') {
      let end = i + 1;
      while (end < raw.length && raw[end] !== '"') end += raw[end] === '\\' ? 2 : 1;
      if (end >= raw.length) return null;
      const token = raw.slice(i, end + 1);
      const colon = /^\s*:/.exec(raw.slice(end + 1));
      if (!colon) {
        out += token;
        i = end;
        continue;
      }
      if (top?.open !== '{') return null;
      out += token + colon[0];
      top.key = token;
      top.valueStart = out.length;
      i = end + colon[0].length;
      continue;
    }
    if (ch === ',' && top?.open === '{') {
      conflict = !closeValue(top, out) || conflict;
    } else if (ch === '{' || ch === '[') {
      stack.push(frame(ch));
    } else if (ch === '}' || ch === ']') {
      const matches = top?.open === (ch === '}' ? '{' : '[');
      const closesRootEarly = matches && stack.length === 1 && /^\s*,/.test(raw.slice(i + 1));
      if (!matches || closesRootEarly) {
        if (edited) return null;
        edited = true;
        continue;
      }
      if (ch === '}') conflict = !closeValue(top, out) || conflict;
      stack.pop();
      if (stack.length === 0 && raw.slice(i + 1).trim()) return null;
    }
    out += ch;
  }
  const open = stack.length;
  if (!edited && open === 0) return null;
  if (stack.some((item) => item.open === '[')) return null;
  if (open > 0 && !/(?:["}\]]|true|false|null)\s*$/.test(raw)) return null;
  while (stack.length > 0) {
    conflict = !closeValue(stack.pop(), out) || conflict;
    out += '}';
  }
  return conflict ? false : out;
}
