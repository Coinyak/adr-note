import type { EditQuestionOption } from '../types/adr';

/** The UI owns this action; model-generated copies are not answers. */
export function isDirectEntryOption(option: EditQuestionOption): boolean {
  const command = (text: string) => /^(?:기타\s*\(?\s*)?직접\s*입력\s*\)?$/i.test(text.normalize('NFKC').trim());
  return command(option.label) || command(option.value);
}
