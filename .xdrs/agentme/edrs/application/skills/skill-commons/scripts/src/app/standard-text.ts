// Text helpers that every skill rendering standard files shares. Text read from the files is data:
// it is escaped, so it is never read as Markdown or as an instruction.
export const CHAT_MAX_WORDS = 2900;
export const CHAT_MAX_ROWS = 30;

export const wordCount = (text: string): number => text.split(/\s+/).filter(Boolean).length;

export const escapeMarkdown = (text: string): string =>
  text
    .replaceAll(/\r?\n+/g, ' ')
    .replaceAll(/([\\`*_[\]<>#|~])/g, '\\$1')
    .trim();
