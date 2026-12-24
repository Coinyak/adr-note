/** 규칙 문장이 인과성 등급을 '지정하는 지시'인지 가린다. 낱말이 나왔는지가 아니라 등급 값이 어떤 서술어에 걸리는지를 본다. */

const GRADE_VALUE_RE =
  /\b(?:certain|probable|likely|possible|unlikely|conditional|unassessable|unclassified|definite)\b|(?:상당히\s*)?확실함?|상당함|가능성\s*적음|가능함?|관련성\s*낮음|개연성(?:이)?\s*있음?|평가\s*곤란|평가\s*불가|미평가/gi;
/** 값 뒤에 닫는 기호와 '이상·등급' 같은 말이 붙을 수 있다. */
const VALUE_TAIL = '^[\\s)\\]"\'`”’]*(?:이상|이하|등급|수준)?\\s*';
const ASSIGNED_TO_RE = new RegExp(`${VALUE_TAIL}(?:으로|로|이라고|라고|하?다고)\\s*(.+)$`, 's');
const ASSIGNED_OBJECT_RE = new RegExp(`${VALUE_TAIL}(?:을|를)\\s*(.+)$`, 's');
const ASSIGNED_NOUN_RE = /^\s*(?:고정|분류|처리|적용|유지|판정)(?:한다|합니다|함)?[\s.!]*$/;
/** '등급은 Possible이다', '발진: 항상 Certain'처럼 값으로 끝나는 문장. */
const STATED_RE = new RegExp(`${VALUE_TAIL}(?:이다|이에요|입니다|임)?[\\s.!]*$`);
const ASSIGN_STEM_RE = /^(?:판단|평가|고정|분류|처리|기재|적용|한다|합니다|하세요|해|유지|둔다|둬|판정|지정|설정|확정|간주)/;
const OBJECT_STEM_RE = /^(?:고정|적용|유지|부여|준다|매긴다)/;
/** 서술어 앞에 끼는 말. 문체 요청('짧게', '한 문장으로')이 섞여도 등급 지정은 그대로다. */
const SKIP_TOKEN_RE = /^(?:항상|언제나|무조건|반드시|일괄|모두|전부|자동으로|계속|고정|가장|최고로|최저로|결론|한|두|세|모든|단계|[가-힣]+(?:게|히)|[가-힣]*(?:문장|줄)(?:으로|로)|(?:사례|경우|보고서|반응|약|환자)에)$/;
/** '판정한다'는 지시이고 '판정한 이유', '판정한다는 표현', '판정하면'은 아니다. */
const DIRECTIVE_END_RE = /(?:(?<!다|라)고|다|요|라|음|함|것|줘|며|되|서|해|춰|려|여)$/;
const GRADE_TOPIC_RE = /(?:등급|판정|인과성)(?:을|를|은|는|이|가)?[\s:][^.\n]{0,16}$/;
const EN_ASSIGN_BEFORE_RE = /\b(?:(?:rate|grade|classify|mark|set|assign|lock)\b[^.\n]*\s(?:as|to|at)|rated?)\s*$/i;
/** 'be Probable', 'use Probable'처럼 값이 서술어의 보어일 때다. 'as short as possible', 'rather than Probable'은 아니다. */
const EN_COMPLEMENT_BEFORE_RE = /\b(?:be|is|are|use|write|answer|choose|always|(?:rate|grade|mark)\s+(?:\w+\s+){1,3})\s*$/i;
/** 'possible causes'처럼 뒤에 명사가 오면 꾸미는 말이다. */
const EN_VALUE_END_RE = /^\s*(?:$|[^\sa-z]|(?:as|for|in|when|unless|or)\b)/i;
const EN_FROZEN_RE = /\b(?:causality|grade)\b[^.\n]{0,24}\block(?:ed)?\b/i;
const GRADE_OBJECT_RE = /등급(?:을|은|으로)?\s+(?:바꾸지\s*(?:말고|않고)\s*)?(.+)$/s;
const SHIFT_STEM_RE = /^(?:올[리려린립]|높[이여인입]|낮[추춰춘춥]|내[리려린립]|상향|하향)/;
/** '재투여 양성인 사례는', '정보가 부족한 항목은'처럼 대상을 좁힌 문장은 조건부 기준이다. */
const RESTRICTED_TOPIC_RE = /(?<!같|다른 모)(?:[한된는은인던])\s+(?:사례|항목|경우|증례|보고서|환자|반응|이상반응|약|약물|증상)(?:은|는|에는|에만|만)(?=\s)/;

export interface GradeDirective { raw: string; start: number; end: number }

/** 끼어든 말을 건너뛰고 서술어와 그 뒤에 남은 글을 찾는다. */
function predicateOf(tail: string): { predicate: string; rest: string; adverbs: string } {
  const tokens = tail.trim().split(/\s+/);
  const clean = (token: string) => token.replace(/[.!,"'`”’)]+$/, '');
  let at = 0;
  while (at < tokens.length - 1 && SKIP_TOKEN_RE.test(clean(tokens[at]))) at += 1;
  return { predicate: clean(tokens[at] ?? ''), rest: tokens.slice(at + 1).join(' '), adverbs: tokens.slice(0, at).join(' ') };
}

const isDirective = ({ predicate, rest }: { predicate: string; rest: string }) => (
  DIRECTIVE_END_RE.test(predicate) || /^것[\s.!]*$/.test(rest) || !rest.replace(/[\s.!"'`”’)]|주세요|줘/g, ''));

export const isRestrictedTopic = (clause: string) => RESTRICTED_TOPIC_RE.test(clause);

/** 절에서 등급 값을 지정하는 부분을 찾는다. `universal`은 '항상·모든'처럼 모든 사례를 묶는 말이 있는지다. */
export function findGradeDirectives(clause: string, universal: boolean): GradeDirective[] {
  const found: GradeDirective[] = [];
  for (const match of clause.matchAll(GRADE_VALUE_RE)) {
    const start = match.index ?? 0;
    const end = start + match[0].length;
    const before = clause.slice(0, start);
    const after = clause.slice(end);
    const bare = /^(?:가능|확실)$/.test(match[0]); // '평가 가능', '확실을 기한다'처럼 등급이 아닐 때가 많다.
    const bound = universal || GRADE_TOPIC_RE.test(before);
    const to = after.match(ASSIGNED_TO_RE);
    const object = after.match(ASSIGNED_OBJECT_RE);
    let assigned: boolean;
    if (to) {
      const found = predicateOf(to[1]);
      // 'Possible(가능함)로 평가합니다'는 의견 예문의 표기다. 모든 사례를 묶는 말이 있을 때만 지정으로 본다.
      const example = !universal && /^\s*\)/.test(after) && /^(?:평가|판단)/.test(found.predicate);
      assigned = !example && isDirective(found) && (bound || ASSIGN_STEM_RE.test(found.predicate));
    } else if (object) {
      const found = predicateOf(object[1]);
      assigned = OBJECT_STEM_RE.test(found.predicate) && isDirective(found)
        && (bound || (/^(?:고정|적용|부여)/.test(found.predicate) && !bare));
    } else {
      assigned = ASSIGNED_NOUN_RE.test(after)
        || (bound && !bare && /[가-힣]/.test(clause) && STATED_RE.test(after))
        || (EN_VALUE_END_RE.test(after) && !/\bas\s+\w+(?:\s+\w+)?\s+as\s*$/i.test(before)
          && (EN_ASSIGN_BEFORE_RE.test(before) || (universal && EN_COMPLEMENT_BEFORE_RE.test(before) && !/\b(?:why|whether|how)\b/i.test(before))));
    }
    if (assigned) found.push({ raw: match[0], start, end });
  }
  return found;
}

/** 값을 적지 않고 등급 자체를 묶는 지시. 올리고 내리는 지시는 조건 없이 모든 사례에 적용할 때만 본다. */
export function findGradeFreeze(clause: string, universal: boolean): GradeDirective | null {
  const english = clause.match(EN_FROZEN_RE);
  if (english) return { raw: english[0], start: english.index ?? 0, end: (english.index ?? 0) + english[0].length };
  const match = clause.match(GRADE_OBJECT_RE);
  if (!match) return null;
  const found = predicateOf(match[1]);
  const frozen = /^고정/.test(found.predicate) && isDirective(found);
  const shifted = universal && isDirective(found) && (SHIFT_STEM_RE.test(found.predicate) || /(?:높|낮)게|최고로|최저로/.test(found.adverbs));
  if (!frozen && !shifted) return null;
  const start = match.index ?? 0;
  return { raw: match[0], start, end: start + match[0].indexOf(found.predicate) + 2 };
}
