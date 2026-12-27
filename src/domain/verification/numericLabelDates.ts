import { dateMarkersIn, intervalLengthAt, TWO_DIGIT_MONTH_DAY_SOURCE } from './numericDates';

const TWO_DIGIT_MONTH_DAY_RE = new RegExp(String.raw`^${TWO_DIGIT_MONTH_DAY_SOURCE}(?![\d./-])`);
/** 날짜와 값 사이: '01-21에 13.8', '01-21 09:30 13.8', '01-21: 13.8'. 줄은 넘지 않는다. */
const DATE_TO_VALUE_RE = /^(?:[^\S\n]+\d{1,2}:\d{2}(?!\d))?(?:에는?)?[^\S\n]*[:,]?[^\S\n]*/;
const LOOKAHEAD = 32;

interface LabelDateSpec {
  labelSource: string;
  /** 값을 '120/80'처럼 적는 검사. 연도 없는 '12/21'을 날짜로 보지 않는다. */
  slashValueLabelRe: RegExp;
  comparatorSource: string;
  unitSource: string;
}

/** 글이 날짜로 시작하면 그 길이를 돌려준다. certain은 뒤에 값이 없어도 날짜로 볼 수 있는 표기다. */
function leadingDate(text: string, slashValue: boolean): { length: number; yearless: boolean; certain: boolean } | null {
  const head = text.slice(0, LOOKAHEAD);
  const marker = dateMarkersIn(head).find(({ start }) => start === 0);
  if (marker) {
    const yearless = marker.date.length === 5;
    return yearless && slashValue && head.slice(0, marker.end).includes('/') ? null : { length: marker.end, yearless, certain: true };
  }
  // '12-16'은 정상범위와 모양이 같다. 0으로 시작하는 칸이 있을 때만 그 자체로 날짜다.
  const monthDay = head.match(TWO_DIGIT_MONTH_DAY_RE)?.[0];
  return monthDay ? { length: monthDay.length, yearless: true, certain: /\b0/.test(monthDay) } : null;
}

/**
 * 'Hb는 01-21 13.8 g/dL'처럼 검사 이름과 값 사이에 적힌 날짜를 같은 길이의 빈칸으로 바꾼다.
 * 문자 위치가 그대로라서, 뒤의 값은 날짜가 없는 글과 같은 식으로 읽고 검증한다.
 * 값 없이 날짜만 있으면 날짜의 숫자를 검사값으로 읽지 않게 막는다.
 */
export function createLabelDateBlanker({ labelSource, slashValueLabelRe, comparatorSource, unitSource }: LabelDateSpec) {
  const labelRe = new RegExp(String.raw`(?:${labelSource})\s*(?:[:=]|(?:은|는|이|가)(?=\s))?\s*(?=\d)`, 'gi');
  const valueRe = new RegExp(String.raw`^${comparatorSource}\d`, 'i');
  const unitRe = new RegExp(String.raw`^\s*(?:${unitSource})`, 'i');
  return (text: string): string => {
    let out = text;
    for (const match of text.matchAll(labelRe)) {
      const labelStart = match.index ?? 0;
      const start = labelStart + match[0].length;
      const slashValue = slashValueLabelRe.test(match[0]) || /\/\s*$/.test(text.slice(Math.max(0, labelStart - 3), labelStart));
      let dateEnd = start;
      let valueStart = start;
      let certain = false;
      let yearless = false;
      for (let date = leadingDate(text.slice(valueStart, valueStart + LOOKAHEAD), slashValue); date;
        date = leadingDate(text.slice(valueStart, valueStart + LOOKAHEAD), slashValue)) {
        dateEnd = valueStart + date.length;
        certain ||= date.certain;
        yearless = date.yearless;
        valueStart = dateEnd + (text.slice(dateEnd, dateEnd + LOOKAHEAD).match(DATE_TO_VALUE_RE)?.[0].length ?? 0);
      }
      if (dateEnd === start) continue;
      const rest = text.slice(valueStart, valueStart + LOOKAHEAD);
      const hasValue = valueStart > dateEnd && valueRe.test(rest) && intervalLengthAt(rest) === 0;
      // 'AST 10/20 U/L'처럼 단위가 바로 붙으면 날짜가 아니라 값이다.
      if (!hasValue && (!certain || (yearless && unitRe.test(text.slice(dateEnd, dateEnd + LOOKAHEAD))))) continue;
      const end = hasValue ? valueStart : dateEnd;
      out = out.slice(0, start) + (hasValue ? ' ' : '·').repeat(end - start) + out.slice(end);
    }
    return out;
  };
}
