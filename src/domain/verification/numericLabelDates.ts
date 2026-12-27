import { dateMarkersIn, intervalLengthAt, TWO_DIGIT_MONTH_DAY_SOURCE } from './numericDates';

const TWO_DIGIT_MONTH_DAY_RE = new RegExp(String.raw`^${TWO_DIGIT_MONTH_DAY_SOURCE}(?![\d./-])`);
/** 날짜와 값 사이: '01-21에 13.8', '01-21 09:30:15 13.8', '01-21: 13.8'. 줄은 넘지 않는다. */
const DATE_TO_VALUE_SOURCE = String.raw`(?:[^\S\n]+\d{1,2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?!\d|:\d))?(?:에는?)?[^\S\n]*[:,]?[^\S\n]*`;
/** 숫자가 값으로 끝나는 자리: 빈칸·구두점·줄 끝·조사·비교어·배수 표기·`회/분`. '9시'·'2차'·'3회'·'10^3'의 숫자는 값이 아니다. */
export const VALUE_END_SOURCE = String.raw`(?=$|[^\p{L}\p{N}^/.,:]|[.,:](?!\d)|[x×]\s*10|K(?![a-z])|회\s*\/\s*분|으?로|에서|까지|부터|[이가은는을를과와도였]|미만|초과)`;
/** 가장 긴 날짜 표기('2026년 12월 21일')와 그 뒤의 경계까지 볼 길이. */
const DATE_LOOKAHEAD = 32;

interface LabelDateSpec {
  labelSource: string;
  /** 값을 '120/80'처럼 적는 검사. 연도 없는 '12/21'을 날짜로 보지 않는다. */
  slashValueLabelRe: RegExp;
  comparatorSource: string;
  numberSource: string;
  unitSource: string;
}

interface LeadingDate {
  length: number;
  yearless: boolean;
  /** 뒤에 값이 없어도 날짜로 볼 수 있는 표기. */
  certain: boolean;
}

/** 글의 이 자리에서 시작하는 날짜. */
function dateAt(text: string, at: number, slashValue: boolean, slashGroup: boolean): LeadingDate | null {
  const head = text.slice(at, at + DATE_LOOKAHEAD);
  const marker = dateMarkersIn(head).find(({ start }) => start === 0);
  if (marker) {
    const raw = head.slice(0, marker.end);
    const yearless = marker.date.length === 5;
    if ((slashValue && yearless && raw.includes('/')) || (slashGroup && /^\d{1,2}\/\d{1,2}\/\d{1,2}$/.test(raw))) return null;
    return { length: marker.end, yearless, certain: true };
  }
  // '12-16'은 정상범위와 모양이 같다. 0으로 시작하는 칸이 있을 때만 그 자체로 날짜다.
  const monthDay = head.match(TWO_DIGIT_MONTH_DAY_RE)?.[0];
  return monthDay ? { length: monthDay.length, yearless: true, certain: /\b0/.test(monthDay) } : null;
}

/** 'AST / ALT'의 ALT처럼 바로 앞이 빗금인 검사 이름인가. */
function followsSlash(text: string, labelStart: number): boolean {
  let at = labelStart - 1;
  while (at >= 0 && /\s/.test(text[at])) at -= 1;
  return text[at] === '/';
}

/**
 * 'Hb는 01-21 13.8 g/dL'처럼 검사 이름과 값 사이에 적힌 날짜를 같은 길이의 빈칸으로 바꾼다.
 * 문자 위치가 그대로라서, 뒤의 값은 날짜가 없는 글과 같은 식으로 읽고 검증한다.
 * 값 없이 날짜만 있거나 날짜가 다른 줄에 있으면, 날짜의 숫자를 검사값으로 읽지 않게 막기만 한다.
 */
export function createLabelDateBlanker({ labelSource, slashValueLabelRe, comparatorSource, numberSource, unitSource }: LabelDateSpec) {
  const labelRe = new RegExp(String.raw`(?:${labelSource})\s*(?:[:=]|(?:은|는|이|가)(?=\s))?\s*(?=\d)`, 'gi');
  const lengthAt = (re: RegExp, text: string, at: number) => {
    re.lastIndex = at;
    return re.exec(text)?.[0].length ?? 0;
  };
  const gapRe = new RegExp(DATE_TO_VALUE_SOURCE, 'y');
  const valueRe = new RegExp(String.raw`${comparatorSource}${numberSource}(?:${VALUE_END_SOURCE}|(?=${unitSource}))`, 'iuy');
  const slashValueRe = new RegExp(String.raw`${comparatorSource}${numberSource}\s*\/\s*\d`, 'iuy');
  const unitRe = new RegExp(String.raw`\s*(?:${unitSource})`, 'iy');
  return (text: string): string => {
    let out = text;
    for (const match of text.matchAll(labelRe)) {
      const labelStart = match.index ?? 0;
      const start = labelStart + match[0].length;
      const slashGroup = followsSlash(text, labelStart);
      const slashValue = slashValueLabelRe.test(match[0]) || slashGroup;
      let dateEnd = start;
      let valueStart = start;
      let certain = false;
      let hasValue = false;
      for (let date = dateAt(text, start, slashValue, slashGroup); date; date = dateAt(text, valueStart, slashValue, slashGroup)) {
        // 'AST 10/20 U/L'처럼 단위가 붙은 연도 없는 표기는 날짜가 아니라 값이다.
        if (date.yearless && lengthAt(unitRe, text, valueStart + date.length) > 0) {
          hasValue = dateEnd > start;
          break;
        }
        dateEnd = valueStart + date.length;
        certain ||= date.certain;
        valueStart = dateEnd + lengthAt(gapRe, text, dateEnd);
      }
      if (dateEnd === start) continue;
      hasValue ||= valueStart > dateEnd && intervalLengthAt(text.slice(valueStart, valueStart + DATE_LOOKAHEAD)) === 0
        && (lengthAt(valueRe, text, valueStart) > 0 || (slashValue && lengthAt(slashValueRe, text, valueStart) > 0));
      const skip = hasValue && !match[0].includes('\n');
      if (!skip && !certain) continue;
      const end = skip ? valueStart : dateEnd;
      out = out.slice(0, start) + (skip ? ' ' : '·').repeat(end - start) + out.slice(end);
    }
    return out;
  };
}
