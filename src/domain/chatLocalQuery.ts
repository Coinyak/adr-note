import type { AdrCase } from '../types/adr';
import { isValidIsoDate, normalizeKoreanDateToIso } from '../utils/dateValidation';
import { isDateValueEmpty } from '../utils/dateGaps';
import type { LocalChatAction } from './chatActions';

type DateField = '발현일' | '투여 시작일' | '투여 종료일' | '종료일';
const dateFields: DateField[] = ['발현일', '투여 시작일', '투여 종료일', '종료일'];

function dateValues(report: AdrCase, field: DateField): string[] {
  const rows = field.startsWith('투여') ? report.suspectRows : report.adrRows;
  return rows.map((row) => {
    const raw = (field.endsWith('종료일') ? row.endDate : row.startDate).trim();
    if (isDateValueEmpty(raw)) return '';
    return normalizeKoreanDateToIso(raw) ?? raw;
  });
}

/** Only exact calendar dates in unambiguous rows are eligible for arithmetic. */
export function lookupDateValues(
  text: string, report: AdrCase, requestedCheck: boolean,
): LocalChatAction | null {
  let rest = text.replace(/\s+/g, '');
  const fields = dateFields.filter((field) => {
    const key = field.replace(' ', '');
    if (!rest.includes(key)) return false;
    rest = rest.replaceAll(key, '');
    return true;
  });
  if (!fields.length) return null;
  const interval = ['며칠', '간격', '기간', '차이'].some((word) => rest.includes(word));
  // A check without a request for a value still compares the body and table.
  if (requestedCheck && !interval && !rest.includes('언제')) return null;
  return dateFieldResult(report, fields, interval);
}

export function dateFieldResult(report: AdrCase, fields: DateField[], interval: boolean): LocalChatAction {
  const values = fields.map((field) => dateValues(report, field));
  const reply = fields.map((field, i) => {
    const dates = values[i];
    if (dates.length > 1) return `${field} 후보가 여러 개예요. 어느 행인지 알려주세요.`;
    return `${field} · ${dates[0] || '입력된 날짜가 없어요.'}`;
  });
  if (interval) {
    // The form validator accepts an empty optional field. Arithmetic needs a value.
    const exactPair = values.length === 2 && values.every((dates) =>
      dates.length === 1 && dates[0] !== '' && isValidIsoDate(dates[0]));
    if (exactPair) {
      const [a, b] = values.map(([iso]) => Date.parse(iso));
      reply.push(`두 날짜의 간격은 ${Math.abs(a - b) / 86_400_000}일입니다.`);
    } else {
      reply.push('간격을 계산하려면 시작과 끝을 각각 하루로 특정해야 해요.');
    }
  }
  return { meta: '날짜 확인', reply: reply.join('\n') };
}

// A closed grammar describes what local tools can answer. An unknown subject,
// requested output, or operation is left to the answer model with all evidence.
const shared = [
  '현재', '이번', '이', '해당', '지금', '문서', '보고서', '표', '본문', '항목', '값',
  '과', '와', '이랑', '랑', '및', '그리고', '둘', '다', '모두', '함께', '좀',
  '은', '는', '의', '가', '을', '를', '에서', '에', '만', '도', '인지',
  '무엇', '뭐야', '뭔가요', '알려', '보여', '봐', '확인', '점검', '조회', '찾아', '체크',
  '해', '하고', '주고', '줘', '주세요', '주십시오', '줄래', '요',
];
const operands = {
  rules: ['작성', '규칙', '지침', '스타일', '가이드', '저장된', '설정된', '목록'],
  blanks: ['빈칸', '빈', '칸', '비어', '있는', '누락', '미입력', '빠진'],
  dates: [
    ...dateFields, '투여', '시작일', '날짜', '일자', '시점', '대조', '비교', '일치', '불일치',
    '맞는지', '맞아', '다른지', '틀린', '오류', '언제', '사이', '며칠', '간격', '기간', '차이',
  ],
};

export function localQueryCovered(text: string, tools: Record<keyof typeof operands, boolean>): boolean {
  const lexicon = [...shared];
  for (const key of Object.keys(operands) as (keyof typeof operands)[]) {
    if (tools[key]) lexicon.push(...operands[key]);
  }
  lexicon.sort((a, b) => b.length - a.length);
  return text.split(/[\s.,?!。？！]+/).every((word) => {
    while (word) {
      const token = lexicon.find((value) => word.startsWith(value));
      if (!token) return false;
      word = word.slice(token.length);
    }
    return true;
  });
}

export function combineLookups(results: LocalChatAction[]): LocalChatAction | null {
  if (results.length <= 1) return results[0] ?? null;
  const jumps = results.flatMap((result) => result.fieldJumps ?? []);
  return {
    reply: results.map((result) => result.reply).join('\n\n---\n\n'),
    meta: results.map((result) => result.meta).join(' · ').replace('빈칸 확인 · 날짜 확인', '빈칸 · 날짜 확인'),
    fieldJumps: [...new Map(jumps.map((jump) => [`${jump.targetAriaLabel}::${jump.targetTestId ?? ''}`, jump])).values()],
  };
}
