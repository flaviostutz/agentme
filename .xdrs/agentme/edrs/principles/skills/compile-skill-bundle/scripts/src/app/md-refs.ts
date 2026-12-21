export type MdLink = {
  // Range of the whole `[text](href)` match.
  start: number;
  end: number;
  text: string;
  href: string;
  // Range of the href inside the parentheses.
  hrefStart: number;
  hrefEnd: number;
  inReferences: boolean;
  // True inside the `## Instructions` section, where runtime dependencies are linked (_core-adr-policy-025 rule 08).
  inInstructions: boolean;
  image: boolean;
};

export type MdMention = {
  start: number;
  end: number;
  // Optional `<skill-dir>/` or `./` before the path, kept as is when the mention is rewritten.
  prefix: string;
  path: string;
  line: number;
};

export type MdScan = {
  links: readonly MdLink[];
  mentions: readonly MdMention[];
};

type Range = { start: number; end: number };

export type { Range };

const LINK_PATTERN = /(!?)\[([^\]\n]*)\]\(([^)\s]+)(?:\s+"[^"\n]*")?\)/g;
const MENTION_PATTERN =
  /(?<![\w./@:-])((?:<skill-dir>\/|\.\/)?)((?:\.\.\/)*[\w.-]+(?:\/[\w.-]+)+)/g;

const lineStarts = (text: string): readonly number[] => [
  0,
  ...[...text.matchAll(/\n/g)].map((match) => match.index + 1),
];

const fenceRanges = (text: string): readonly Range[] => {
  const lines = text.split('\n');
  const starts = lineStarts(text);
  const result = lines.reduce(
    (state, line, index) => {
      if (!/^\s*(```|~~~)/.test(line)) return state;
      if (state.open === undefined) return { ...state, open: starts[index] };
      return {
        open: undefined,
        ranges: [...state.ranges, { start: state.open, end: starts[index] + line.length }],
      };
    },
    { open: undefined as number | undefined, ranges: [] as readonly Range[] },
  );
  return result.open === undefined
    ? result.ranges
    : [...result.ranges, { start: result.open, end: text.length }];
};

// Offsets where a `## <title>` section starts and ends (it ends at the next heading of the same or a higher level).
export const sectionRanges = (text: string, wanted: string): readonly Range[] => {
  const headings = [...text.matchAll(/^(#{1,6})\s+(.*?)\s*$/gm)].map((match) => ({
    level: match[1].length,
    title: match[2],
    start: match.index,
  }));
  return headings.flatMap((heading, index) => {
    if (heading.title.toLowerCase() !== wanted) return [];
    const next = headings.slice(index + 1).find((candidate) => candidate.level <= heading.level);
    return [{ start: heading.start, end: next?.start ?? text.length }];
  });
};

const inside = (ranges: readonly Range[], offset: number): boolean =>
  ranges.some((range) => offset >= range.start && offset < range.end);

const overlaps = (ranges: readonly Range[], start: number, end: number): boolean =>
  ranges.some((range) => start < range.end && end > range.start);

// Finds links (outside fenced blocks) and path-like mentions (anywhere outside links). Existence is decided by the caller.
export const scanMarkdown = (text: string): MdScan => {
  const fences = fenceRanges(text);
  const references = sectionRanges(text, 'references');
  const instructions = sectionRanges(text, 'instructions');
  const links = [...text.matchAll(LINK_PATTERN)]
    .filter((match) => !inside(fences, match.index))
    .map((match): MdLink => {
      const hrefStart = match.index + match[0].indexOf('](') + 2;
      return {
        start: match.index,
        end: match.index + match[0].length,
        text: match[2],
        href: match[3],
        hrefStart,
        hrefEnd: hrefStart + match[3].length,
        inReferences: inside(references, match.index),
        inInstructions: inside(instructions, match.index),
        image: match[1] === '!',
      };
    });
  const starts = lineStarts(text);
  const mentions = [...text.matchAll(MENTION_PATTERN)]
    .map((match): MdMention => {
      const trimmed = match[2].replace(/\.+$/, '');
      const start = match.index;
      return {
        start,
        end: start + match[1].length + trimmed.length,
        prefix: match[1],
        path: trimmed,
        line: starts.filter((offset) => offset <= start).length,
      };
    })
    .filter((mention) => !overlaps(links, mention.start, mention.end));
  return { links, mentions };
};
