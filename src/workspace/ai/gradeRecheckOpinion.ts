/**
 * 등급을 다시 물어 바뀐 뒤, 검토의견에서 그 등급과 이유를 말한 문장만 AI가 고치게 한다.
 * 앱은 수치와 약 이름을 지킨 문장만 옮기고, 그 밖에는 의견을 쓴 그대로 둔다.
 */
import { extractWhoKey, WHO_KO_LABEL } from '../../domain/evalChecklistOpinion';
import { extractWhoMentions } from '../../domain/opinionGradeContext';
import { extractJsonFromReply } from './longEmrPipelineSupport';

export interface ChangedGrade {
  drug: string;
  term: string;
  from: string;
  to: string;
}

const named = (grade: string) => `${grade} (${WHO_KO_LABEL[grade]})`;

/** 의견에 바뀌기 전 등급이 적혀 있는지. 등급 불일치 안내를 내는 것과 같은 판독기로 본다. */
export function namesOldGrade(opinion: string, changed: readonly ChangedGrade[]): boolean {
  return extractWhoMentions(opinion).some((mention) => changed.some((item) => item.from === extractWhoKey(mention.grade)));
}

export function buildOpinionFixPrompt(input: {
  opinion: string;
  changed: readonly ChangedGrade[];
  onlyPair: boolean;
  /** 등급을 다시 물었을 때 받은 답. */
  reason: string;
}): string {
  const changes = input.onlyPair
    ? `같은 기록을 다시 평가해 WHO-UMC 등급이 ${named(input.changed[0].from)}에서 ${named(input.changed[0].to)}(으)로 바뀌었다. 다시 평가한 근거:`
    : `같은 기록을 다시 평가해 아래 쌍의 WHO-UMC 등급이 바뀌었다.\n${input.changed
      .map((item) => `약: ${item.drug} / 이상반응: ${item.term}: ${named(item.from)}에서 ${named(item.to)}`)
      .join('\n')}\n위의 쌍만 바뀌었다. 다시 평가한 근거:`;
  return [
    `검토의견:\n"""${input.opinion}"""`,
    changes,
    input.reason.slice(0, 1500),
    '검토의견에서 WHO-UMC 등급이나 그 등급을 고른 이유를 말한 문장만 새 등급에 맞게 고친다. 다른 문장, 날짜, 수치, 약 이름, 한국형·Naranjo 점수는 건드리지 않는다. before에는 검토의견의 문장을 글자 그대로 옮긴다. 고칠 문장이 없으면 빈 목록을 준다.',
    'JSON만 답한다: {"sentences":[{"before":"원래 문장","after":"고친 문장"}]}',
  ].join('\n');
}

const numbersOf = (text: string) => (text.match(/\d+(?:[.,]\d+)*/g) ?? []).sort().join('|');

/** 표의 약 칸에서 이름 낱말만 뽑는다. `아스피린(aspirin) 100mg`은 `아스피린`과 `aspirin`이다. */
const nameWords = (drugs: readonly string[]) =>
  drugs.flatMap((drug) => drug.toLowerCase().split(/[\s()[\],/+·]+/)).filter((word) => word.length > 1 && !/\d/.test(word));

/** 의견에 한 번만 나오는 문장을, 수치가 같고 약 이름을 지킨 문장으로만 바꾼다. */
export function applyOpinionSentences(
  opinion: string,
  sentences: readonly { before?: unknown; after?: unknown }[],
  drugs: readonly string[],
): string {
  const names = nameWords(drugs);
  return sentences.reduce<string>((text, item) => {
    const before = typeof item?.before === 'string' ? item.before : '';
    const after = typeof item?.after === 'string' ? item.after : '';
    if (!before || !after.trim()) return text;
    const parts = text.split(before);
    const keeps = numbersOf(before) === numbersOf(after)
      && names.every((name) => !before.toLowerCase().includes(name) || after.toLowerCase().includes(name));
    return parts.length === 2 && keeps ? parts.join(after) : text;
  }, opinion);
}

export function correctOpinion(opinion: string, reply: string, drugs: readonly string[]): string {
  const sentences = extractJsonFromReply<{ sentences?: unknown }>(reply)?.sentences;
  return Array.isArray(sentences) ? applyOpinionSentences(opinion, sentences, drugs) : opinion;
}
