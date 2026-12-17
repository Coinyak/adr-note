import type { ChatChoicePrompt } from '../types/adr';

const PURE_EDIT_COMMAND_LINE_RE =
  /^(?:(?:이|위|아래|다음|해당)\s*)?(?:(?:(?:EMR|emr|경과기록|내용|본문|자료|초안|문서|보고서)\s*)*(?:EMR|emr|경과기록|내용|본문|자료|초안|문서|보고서)(?:을|를|으로|로|도|만|좀)?\s*)?(?:첨삭|교정|다듬기|다듬어|검토)(?:\s*제안)?(?:\s*(?:만들어|생성해|실행해|진행해|해)\s*(?:줘|주세요|주십시오|줄래)?|\s*부탁(?:해|합니다))?[.\s!]*$/i;

/**
 * Extracts adoptable clinical/EMR source text from a chat message or attachments
 * when the A4 editor is empty, ignoring bare proofreading command phrases.
 */
export function extractChatEmrCandidate(text: string, attachedTexts: string[] = []): string {
  const cleanedAttached = attachedTexts.map((item) => item.trim()).filter(Boolean);
  const rawLines = text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  const filteredLines = rawLines.filter((line) => !PURE_EDIT_COMMAND_LINE_RE.test(line));
  const bodyFromText = filteredLines.join('\n').trim();
  const combined = [...cleanedAttached, ...(bodyFromText ? [bodyFromText] : [])].join('\n\n').trim();
  if (!combined) return '';
  if (cleanedAttached.length > 0) return combined;
  if (PURE_EDIT_COMMAND_LINE_RE.test(combined)) return '';
  if (looksLikeLongClinicalPaste(combined)) return combined;
  return combined.length >= 20 ? combined : '';
}

/**
 * When the A4 document is empty during proofreading scope and the user includes EMR/clinical text
 * in chat, offers explicit options instead of failing with "empty document" or silently overwriting.
 */
export function buildEmptyA4ProofreadChoice(
  text: string,
  attachedTexts: string[] = [],
  attachmentLabels: string[] = [],
): ChatChoicePrompt | null {
  const candidate = extractChatEmrCandidate(text, attachedTexts);
  if (!candidate) return null;
  return {
    question: 'A4 본문이 비어 있습니다. 채팅에 입력한 내용을 어떻게 반영할까요?',
    originalRequest: text.trim(),
    attachmentLabels: [...attachmentLabels],
    options: [
      {
        id: 'adopt_emr_edit',
        label: '채팅 내용을 A4 초안으로 반영하고 교정',
        request: '채팅에 입력한 내용을 A4 초안으로 반영하고 교정해줘.',
      },
      {
        id: 'adopt_emr_write',
        label: '채팅 내용으로 A4 보고서 초안 먼저 작성',
        request: '채팅에 입력한 EMR 내용을 바탕으로 A4 보고서 초안을 작성해줘.',
      },
      { id: 'custom', label: '직접 입력' },
    ],
  };
}

const LOCAL_LOOKUP_MAX_CHARS = 300;
const LOCAL_LOOKUP_MAX_LINES = 4;
const LOCAL_PASTE_CLINICAL_CUE_RE =
  /(?:BP\s*\d|HR\s*\d|BT\s*\d|VAS\s*\d|POD\s*#?\d|HD\s*#?\d|\b(?:S|O|A|P)\)|#?\d{2,4}[-./]\d{1,2}[-./]\d{1,2}|복용하지\s*말|금기|투여\s*중단|입원|퇴원|외래|경과기록)/i;

/**
 * Long pasted EMR/clinical notes must reach the report model instead of matching a
 * short read-only lookup just because words like 시점/확인 appear inside them.
 */
export function looksLikeLongClinicalPaste(text: string): boolean {
  const normalized = text.replace(/\s+/g, ' ').trim();
  if (!normalized) return false;
  const lineCount = (text.match(/\n/g)?.length ?? 0) + 1;
  if (normalized.length > LOCAL_LOOKUP_MAX_CHARS || lineCount > LOCAL_LOOKUP_MAX_LINES) return true;
  return normalized.length > 80 && LOCAL_PASTE_CLINICAL_CUE_RE.test(normalized);
}
