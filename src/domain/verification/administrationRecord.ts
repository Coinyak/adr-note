import { drugNameMatches } from '../../utils/drugNameMatch';
import { extractEnglishGenerics } from '../../utils/drugQuery';
import { isOrderLine, judgeMention } from '../emrIndex/contextTagger';
import { RE_TIME } from '../emrIndex/segmenter';
import { buildDrugIdentityIndex } from './drugIdentity';
import { deriveKnownDrugs } from './numericEvidence';
import type { SpanLike } from './types';

/** 처방 목록에 시각과 함께 적히는 투여 표시. `21:00/Y(간호사)`는 투여, `21:00/X(간호사)`는 미투여다. */
const GIVEN_MARK_RE = /\b\d{1,2}:\d{2}\s*\/\s*Y\b/i;
const NOT_GIVEN_MARK_RE = /\b\d{1,2}:\d{2}\s*\/\s*X\b/i;
/** 약 이름 없이 투여 표시로 시작하는 줄. 복사하면서 윗줄의 처방에서 떨어져 나온 것이다. */
const MARK_ONLY_LINE_RE = /^\s*(?:D\d+\s*)?\d{1,2}:\d{2}\s*\/\s*[XY]\b/i;
/** 투여했거나 투여하는 중이라는 말. 처방에 적는 `복용하세요` 같은 안내와 구분한다. */
const GIVEN_RE = /(?<!미)(?:투여|투약|주입|주사|접종)\s*(?:함|했|하였|됨|되었|완료|시작|중(?![단지]))|(?<!미)복용\s*(?:함|했|하였|완료)|\b(?:administered|given)\b/gi;
/** 처방이 아닌 줄에서 썼을 수 있다는 말. 확인 표시를 줄이는 쪽이므로 넓게 잡는다. */
const USED_RE = /(?<!미)(?:투여|투약|주입|주사|접종|복용)|연결|맞[은고았으]|먹|\b(?:administered|given|taken|taking)\b/gi;
/** 투약기록에 약 이름만 적힌 줄이 쓰지 않았다는 기록인지 가린다. */
const NOT_USED_RE = /보류|거부|취소|누락|\b(?:hold|held|refused|omitted)\b/i;
/** 끊었다는 말. 쓰던 약이라는 뜻이지만 미투여 표시보다 앞서지는 않는다. */
const STOPPED_RE = /중단|종료|끊|\b(?:stop(?:ped)?|d\/c)\b/i;

interface ChartLine {
  text: string;
  ordered: boolean;
  /** 투약기록이나 간호기록 안의 줄 */
  charted: boolean;
  /** 같은 문단이거나 같은 날짜의 기록끼리만 견준다. */
  period: string;
}

export interface AdministrationRecords {
  /**
   * 처방만 있고 투여 기록이 없는 약인지 본다. 같은 시기에 다른 약의 투여 기록도 없으면 투여 기록을 빼고 붙여 넣은
   * 원문으로 보고 묻지 않는다. 보류·거부 기록이 있는 약(`refused`)은 다른 약과 견주지 않는다.
   */
  orderedWithoutRecord(drug: string, refused: boolean): boolean;
}

const isGivenAt = (line: string, match: RegExpExecArray) => judgeMention(line, match.index, match.index + match[0].length) === 'confirmed';
const saysGiven = (line: string) => GIVEN_MARK_RE.test(line) || [...line.matchAll(GIVEN_RE)].some((match) => isGivenAt(line, match));

/** 처방이 아닌 줄이 이 약을 썼다고 볼 여지를 남기는지 본다. 보류·거부·예정은 쓴 것이 아니고, `투여 시 발진`은 쓴 것이다. */
function mayBeUsed({ text, ordered, charted }: ChartLine): boolean {
  if (ordered) return false;
  const words = [...text.matchAll(USED_RE)];
  if (words.length > 0) return words.some((match) => isGivenAt(text, match) || /^\s*시\s/.test(text.slice(match.index + match[0].length)));
  return charted && RE_TIME.test(text) && !NOT_GIVEN_MARK_RE.test(text) && !NOT_USED_RE.test(text);
}

/** 원문에 적힌 투여 기록을 모아 둔다. AI가 인용하지 않은 줄의 기록도 함께 본다. */
export function readAdministrationRecords(spans: readonly SpanLike[]): AdministrationRecords {
  const lines: ChartLine[] = [];
  for (const span of spans) {
    const period = span.eventDate || String(span.spanId ?? span.span_id ?? '');
    for (const text of String(span.rawExcerpt ?? span.raw_excerpt ?? '').split(/\r?\n/)) {
      if (!text.trim()) continue;
      const last = lines[lines.length - 1];
      if (last && MARK_ONLY_LINE_RE.test(text)) last.text += ` ${text.trim()}`;
      else lines.push({ text, period, ordered: span.sectionKind === 'order' || isOrderLine(text), charted: span.docType === 'nursing_mar' || span.sectionKind === 'mar' });
    }
  }
  const sourceText = lines.map((line) => line.text).join('\n');
  const recorded = lines.filter(({ text, ordered }) => GIVEN_MARK_RE.test(text) || (!ordered && RE_TIME.test(text) && saysGiven(text)));
  return {
    orderedWithoutRecord(drug, refused) {
      const base = deriveKnownDrugs([{ drug }])[0] ?? drug;
      // 간호기록에는 `Vancomycin HCl`을 `vancomycin`처럼 줄여 적는다. 복합제는 성분 하나만 쓴 기록과 섞이므로 줄이지 않는다.
      const generics = extractEnglishGenerics(drug);
      const names = [base, ...(generics.length === 1 ? generics : []), ...buildDrugIdentityIndex({ sourceText, knownDrugs: [drug] }).knownMatchTerms];
      const own = lines.filter(({ text }) => names.some((name) => drugNameMatches(text, name)));
      // AI가 원문과 다른 이름을 적어 처방 줄에서 찾지 못하면 투여 기록도 찾을 수 없으므로 묻지 않는다.
      const during = new Set(own.filter((line) => line.ordered).map((line) => line.period));
      if (during.size === 0 || (!refused && !recorded.some((line) => during.has(line.period)))) return false;
      if (own.some((line) => saysGiven(line.text) || mayBeUsed(line))) return false;
      return own.some(({ text }) => NOT_GIVEN_MARK_RE.test(text)) || !own.some(({ text, ordered }) => !ordered && STOPPED_RE.test(text));
    },
  };
}
