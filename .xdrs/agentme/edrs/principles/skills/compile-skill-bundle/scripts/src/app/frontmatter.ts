export type Frontmatter = {
  name: string;
  metadata: Readonly<Record<string, string>>;
  // Offset of the first character after the closing `---` line.
  end: number;
};

const unquote = (value: string): string => {
  const trimmed = value.trim();
  const quote = trimmed.charAt(0);
  return (quote === '"' || quote === "'") && trimmed.endsWith(quote) && trimmed.length > 1
    ? trimmed.slice(1, -1)
    : trimmed;
};

// Reads only what the compiler needs: `name` and the one-level `metadata` map. Block scalars are skipped.
export const parseFrontmatter = (text: string): Frontmatter | undefined => {
  if (!text.startsWith('---\n')) return undefined;
  const closing = text.indexOf('\n---', 3);
  if (closing === -1) return undefined;
  const lineEnd = text.indexOf('\n', closing + 1);
  const end = lineEnd === -1 ? text.length : lineEnd + 1;
  const lines = text.slice(4, closing).split('\n');
  const entries = lines.reduce(
    (state, line) => {
      const top = /^([A-Za-z][\w-]*):\s*(.*)$/.exec(line);
      if (top) {
        const [, key, value] = top;
        return {
          section: key,
          name: key === 'name' ? unquote(value) : state.name,
          metadata: state.metadata,
        };
      }
      const nested = /^ {2}([A-Za-z][\w-]*):\s*(.*)$/.exec(line);
      if (nested && state.section === 'metadata') {
        return { ...state, metadata: { ...state.metadata, [nested[1]]: unquote(nested[2]) } };
      }
      return state;
    },
    { section: '', name: '', metadata: {} as Record<string, string> },
  );
  return { name: entries.name, metadata: entries.metadata, end };
};

export const splitList = (value: string | undefined): readonly string[] =>
  (value ?? '')
    .split(',')
    .map((item) => item.trim())
    .filter((item) => item.length > 0);

const setOne = (lines: readonly string[], key: string, value: string): readonly string[] => {
  const metaIndex = lines.indexOf('metadata:');
  if (metaIndex === -1) return lines;
  const blockEnd = lines.findIndex(
    (line, index) => index > metaIndex && !line.startsWith('  ') && line !== '',
  );
  const closeIndex = blockEnd === -1 ? lines.length - 1 : blockEnd;
  const row = `  ${key}: "${value}"`;
  const at = lines.findIndex(
    (line, index) => index > metaIndex && index < closeIndex && line.startsWith(`  ${key}:`),
  );
  if (at !== -1) return lines.map((line, index) => (index === at ? row : line));
  return [...lines.slice(0, closeIndex), row, ...lines.slice(closeIndex)];
};

// Inserts or replaces metadata keys, keeping every other byte of the frontmatter.
export const setMetadataKeys = (
  text: string,
  entries: Readonly<Record<string, string>>,
): string => {
  const frontmatter = parseFrontmatter(text);
  if (!frontmatter) return text;
  const lines = text.slice(0, frontmatter.end).split('\n');
  const updated = Object.entries(entries).reduce(
    (acc, [key, value]) => setOne(acc, key, value),
    lines as readonly string[],
  );
  return updated.join('\n') + text.slice(frontmatter.end);
};

// Removes metadata keys (single-line values only), keeping every other byte of the frontmatter.
export const dropMetadataKeys = (text: string, keys: readonly string[]): string => {
  const frontmatter = parseFrontmatter(text);
  if (!frontmatter) return text;
  const lines = text.slice(0, frontmatter.end).split('\n');
  const metaIndex = lines.indexOf('metadata:');
  const kept = lines.filter(
    (line, index) => !(index > metaIndex && keys.some((key) => line.startsWith(`  ${key}:`))),
  );
  return (metaIndex === -1 ? lines : kept).join('\n') + text.slice(frontmatter.end);
};
