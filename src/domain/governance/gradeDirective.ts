/** 규칙 문장이 인과성 등급을 '지정하는 지시'인지 가린다. 낱말이 나왔는지가 아니라 등급 값이 어떤 서술어에 걸리는지를 본다. */

const GRADE_VALUE_RE =
  /\b(?:certain|probable|likely|possible|unlikely|conditional|unassessable|unclassified|definite)\b|(?:상당히\s*)?확실함?|상당함|가능성\s*적음|가능함?|관련성\s*낮음|개연성\s*있음|평가\s*곤란|평가\s*불가|미평가/gi;
const ADVERBS = '(?:(?:항상|언제나|무조건|반드시|일괄|모두|자동으로|계속|고정(?=\\s)|모든\\s*[가-힣]+에)\\s*)*';
/** 값 바로 뒤가 '~(이상)으로 + 서술어'다. '확실하지 않으면', '가능 여부'처럼 값으로 쓰이지 않은 낱말은 걸리지 않는다. */
const ASSIGNED_TO_RE = new RegExp(`^[\\s)\\]"'”’]*(?:이상|이하|등급|수준)?\\s*(?:으로|로)\\s*${ADVERBS}([가-힣]+(?:\\s*(?:주세요|줘|것))?)(.*)$`, 's');
const ASSIGNED_OBJECT_RE = new RegExp(`^[\\s)\\]"'”’]*(?:등급\\s*)?(?:을|를)\\s*${ADVERBS}((?:고정|적용|유지|부여)[가-힣]*)(.*)$`, 's');
const ASSIGNED_NOUN_RE = /^\s*((?:고정|분류|처리|적용|유지|판정)(?:한다|합니다|함)?)([\s.!]*)$/;
const ASSIGN_STEM_RE = /^(?:판단|평가|고정|분류|처리|기재|적용|한다|합니다|하세요|해|유지|둔다|둬|판정|지정|설정|확정)/;
/** '판정한다'는 지시이고 '판정한 이유', '판정한다는 표현'은 설명이다. */
const DIRECTIVE_END_RE = /(?:다|요|라|음|함|것|줘|고|며|되|서)$/;
const GRADE_TOPIC_RE = /(?:등급|판정|인과성)(?:을|를|은|는|이|가)?\s[^.\n]{0,16}$/;
const EN_ASSIGN_BEFORE_RE = /\b(?:(?:rate|grade|classify|mark|set|assign|lock)\b[^.\n]*\s(?:as|to|at)|rated?)\s*$/i;
/** 'be Probable', 'use Probable'처럼 값이 서술어의 보어일 때다. 'as short as possible', 'rather than Probable'은 아니다. */
const EN_COMPLEMENT_BEFORE_RE = /\b(?:be|is|are|use|answer|choose|always)\s*$/i;
const FROZEN_RE = new RegExp(`등급(?:을|은|으로)?\\s*(?:바꾸지\\s*(?:말고|않고)\\s*)?${ADVERBS}고정([가-힣]*)(.*)$|\\b(?:causality|grade)\\b[^.\\n]{0,24}\\block(?:ed)?\\b`, 'is');
const SHIFTED_RE = /등급[^.\n]{0,24}?(?:(?:높인|낮춘|올린|내린)다|(?:높게|낮게)\s*(?:준|매긴|평가한|판정한|한)다)/;

export interface GradeDirective { raw: string; start: number; end: number }

const isDirective = (predicate: string, rest: string) => (
  DIRECTIVE_END_RE.test(predicate) || !rest.replace(/[\s.!"'”’)]/g, ''));

/** 절에서 등급 값을 지정하는 부분을 찾는다. `universal`은 '항상·모든'처럼 모든 사례를 묶는 말이 있는지다. */
export function findGradeDirectives(clause: string, universal: boolean): GradeDirective[] {
  const found: GradeDirective[] = [];
  for (const match of clause.matchAll(GRADE_VALUE_RE)) {
    const start = match.index ?? 0;
    const end = start + match[0].length;
    const before = clause.slice(0, start);
    const after = clause.slice(end);
    const korean = after.match(ASSIGNED_TO_RE);
    // 'Possible(가능함)로 평가합니다'는 의견 예문의 표기다. 모든 사례를 묶는 말이 있을 때만 지정으로 본다.
    const example = !universal && /^\s*\)/.test(after) && /^(?:평가|판단)/.test(korean?.[1] ?? '');
    const assigned = korean
      ? !example && isDirective(korean[1], korean[2]) && (universal || GRADE_TOPIC_RE.test(before) || ASSIGN_STEM_RE.test(korean[1]))
      : [after.match(ASSIGNED_OBJECT_RE), after.match(ASSIGNED_NOUN_RE)].some((item) => item && isDirective(item[1], item[2]))
        || (EN_ASSIGN_BEFORE_RE.test(before) && !/\bas\s+\w+(?:\s+\w+)?\s+as\s*$/i.test(before))
        || (universal && EN_COMPLEMENT_BEFORE_RE.test(before) && /^[\s.!]*$|^\s+(?:in|for)\s+(?:all|every|each)\b/i.test(after));
    if (assigned) found.push({ raw: match[0], start, end });
  }
  return found;
}

/** 값을 적지 않고 등급 자체를 묶는 지시. 올리고 내리는 지시는 조건 없이 모든 사례에 적용할 때만 본다. */
export function findGradeFreeze(clause: string, universal: boolean): GradeDirective | null {
  const frozen = clause.match(FROZEN_RE);
  const match = frozen && (frozen[1] === undefined || isDirective(`고정${frozen[1]}`, frozen[2] ?? ''))
    ? frozen
    : universal ? clause.match(SHIFTED_RE) : null;
  if (!match) return null;
  const start = match.index ?? 0;
  return { raw: match[0], start, end: start + match[0].length - (match[2]?.length ?? 0) };
}
