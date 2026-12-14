import type { ChatMessage } from '../../types/adr';

export function editableMessageContent(message: ChatMessage): { text: string; attachmentLabels: string[] } {
  if (message.attachmentLabels) {
    return { text: message.text, attachmentLabels: message.attachmentLabels };
  }
  const legacy = message.text.match(/^\[((?:파일:|이미지:)[\s\S]+?)\]\s*/);
  if (!legacy) return { text: message.text, attachmentLabels: [] };
  return {
    text: message.text.slice(legacy[0].length),
    attachmentLabels: legacy[1].split(/,\s*(?=(?:파일:|이미지:))/).filter(Boolean),
  };
}
