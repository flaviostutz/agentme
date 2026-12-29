// Pure parsing and editing of a resolve-pr-comments tracking file held as an array of lines.
// Sections are keyed by their stable `id:` value, never by their title text.

export const SCALAR_FIELDS: readonly string[] = [
  'id',
  'status',
  'source',
  'author-raw',
  'comment-url',
  'type',
  'possible-user-intention',
  'suggested-fix-assessment',
  'criticality',
  'automation-suggestion',
  'action',
  'resolve-on-apply',
  'pending-reply',
];
export const BLOCK_FIELDS: readonly string[] = [
  'source-lines',
  'diff-hunk-raw',
  'suggested-fix',
  'comment-raw',
  'reply-draft',
];
export const LIST_FIELDS: readonly string[] = ['replies-raw', 'possible-follow-ups', 'similar-to'];
const ALL_FIELDS: readonly string[] = [...SCALAR_FIELDS, ...BLOCK_FIELDS, ...LIST_FIELDS];
const NEXT_FIELD_RE = new RegExp(`^(?:${ALL_FIELDS.join('|')}):`);
const LIST_ITEM_RE = /^ {2}- /;
const NO_SECTION_PREFIX = 'no section found';

export type FieldKind = 'scalar' | 'block' | 'list';

export interface SectionRange {
  readonly start: number;
  readonly end: number;
}

export interface FieldLocation {
  readonly lineIdx: number;
  readonly kind: FieldKind;
  readonly suffix: string;
  readonly contentStart: number;
  readonly contentEnd: number;
}

export interface ListRow {
  readonly id: string;
  readonly title: string;
  readonly 'author-raw': string;
  readonly status: string;
  readonly criticality: string;
  readonly 'automation-suggestion': string;
  readonly action: string;
  readonly 'pending-reply': string;
  readonly 'resolve-on-apply': string;
  readonly 'similar-to': string;
}

export const usage = (): string =>
  `Usage:
  update-section.ts init <file> <pr-number> <pr-link> <auto-summary...>  (raw PR summary from stdin)
  update-section.ts append-section <file>                               (full "### ..." section from stdin)
  update-section.ts list <file> [--json]
  update-section.ts get <file> <id> <field> [--joined]  (--joined: rejoin wrapped block paragraphs)
  update-section.ts set <file> <id> <field> <value...>
  update-section.ts set-block <file> <id> <field>   (new value read from stdin)
  update-section.ts set-list <file> <id> <field>    (new items read from stdin, one per line)

<id> is the section's "id:" value (e.g. "review-comment/1935286030"), not the title.
Scalar fields: ${SCALAR_FIELDS.join(', ')}
Block fields (use set-block): ${BLOCK_FIELDS.join(', ')}
List fields (use set-list): ${LIST_FIELDS.join(', ')}

Examples:
  update-section.ts list .tmp/resolve-pr-comments/run-1/review-pr-42.md --json
  update-section.ts get .tmp/resolve-pr-comments/run-1/review-pr-42.md review-comment/1935286030 status

Options:
  -h, --help  Show this help.`;

export const isNoSectionError = (err: unknown): boolean =>
  err instanceof Error && err.message.startsWith(NO_SECTION_PREFIX);

export const headerIndices = (lines: readonly string[]): readonly number[] =>
  lines.flatMap((line, i) => (line.startsWith('### ') ? [i] : []));

const sectionRanges = (lines: readonly string[]): readonly SectionRange[] => {
  const idx = headerIndices(lines);
  return idx.map((start, s) => ({ start, end: idx[s + 1] ?? lines.length }));
};

export const findSectionById = (lines: readonly string[], id: string): SectionRange => {
  const matches = sectionRanges(lines).filter((range) =>
    lines
      .slice(range.start, range.end)
      .some((line) => /^id:\s*(.*)$/.exec(line)?.[1]?.trim() === id),
  );
  if (matches.length === 0) {
    throw new Error(`${NO_SECTION_PREFIX} with id: ${id}`);
  }
  if (matches.length > 1) {
    throw new Error(`ambiguous: ${matches.length} sections found with id: ${id}`);
  }
  return matches[0] as SectionRange;
};

const blockEnd = (lines: readonly string[], from: number, end: number): number => {
  const next = lines.findIndex(
    (line, i) => i >= from && i < end && (NEXT_FIELD_RE.test(line) || line.startsWith('### ')),
  );
  return next === -1 ? end : next;
};

const listEnd = (lines: readonly string[], from: number, end: number): number => {
  const next = lines.findIndex((line, i) => i >= from && (i >= end || !LIST_ITEM_RE.test(line)));
  return next === -1 ? end : Math.min(next, end);
};

// Locates `field:`'s own line plus the line range of any indented content that follows it
// (block-scalar `|` content or a `- ` list), stopping at the next known top-level field or
// the next section header -- never at a bare blank line, since block content legitimately
// contains blank lines.
export const findField = (
  lines: readonly string[],
  start: number,
  end: number,
  field: string,
): FieldLocation => {
  const headRe = new RegExp(`^${field}:(.*)$`);
  const occurrences = lines.flatMap((line, i) =>
    i >= start && i < end && headRe.test(line) ? [i] : [],
  );
  if (occurrences.length === 0) {
    throw new Error(`field "${field}" not found in matched section`);
  }
  if (occurrences.length > 1) {
    throw new Error(
      `field "${field}" appears ${occurrences.length} times in this section -- ambiguous, edit manually`,
    );
  }
  const lineIdx = occurrences[0] as number;
  const suffix = (headRe.exec(lines[lineIdx] as string)?.[1] ?? '').trim();
  const contentStart = lineIdx + 1;
  if (suffix === '|') {
    return {
      lineIdx,
      kind: 'block',
      suffix,
      contentStart,
      contentEnd: blockEnd(lines, contentStart, end),
    };
  }
  if (suffix === '' && contentStart < end && LIST_ITEM_RE.test(lines[contentStart] as string)) {
    return {
      lineIdx,
      kind: 'list',
      suffix,
      contentStart,
      contentEnd: listEnd(lines, contentStart, end),
    };
  }
  return { lineIdx, kind: 'scalar', suffix, contentStart, contentEnd: contentStart };
};

// Rejoins hand-wrapped lines within a paragraph into one logical line, preserving genuine
// blank-line paragraph breaks -- tolerant of drafts written either wrapped or unwrapped.
export const joinParagraphs = (text: string): string => {
  const paragraphs = text
    .split('\n')
    .reduce<string[][]>(
      (acc, line) =>
        line.trim() === ''
          ? [...acc, []]
          : [...acc.slice(0, -1), [...(acc.at(-1) ?? []), line.trim()]],
      [[]],
    )
    .filter((paragraph) => paragraph.length > 0)
    .map((paragraph) => paragraph.join(' '));
  return paragraphs.join('\n\n');
};

export const requireKind = (
  field: string,
  expectedKind: FieldKind,
  fieldSet: readonly string[],
  cmdHint: string,
): void => {
  if (!fieldSet.includes(field)) {
    throw new Error(`field "${field}" is not a ${expectedKind} field -- use ${cmdHint}`);
  }
};

const scalarOrBlank = (lines: readonly string[], range: SectionRange, key: string): string => {
  try {
    return findField(lines, range.start, range.end, key).suffix;
  } catch {
    // field absent in a malformed section -- leave blank, never fail `list`
    return '';
  }
};

const similarToOrBlank = (lines: readonly string[], range: SectionRange): string => {
  try {
    const f = findField(lines, range.start, range.end, 'similar-to');
    return lines
      .slice(f.contentStart, f.contentEnd)
      .map((l) => l.replace(LIST_ITEM_RE, ''))
      .join(', ');
  } catch {
    // field absent in a malformed section -- leave blank, never fail `list`
    return '';
  }
};

export const listRows = (lines: readonly string[]): readonly ListRow[] =>
  sectionRanges(lines).map((range) => ({
    id: scalarOrBlank(lines, range, 'id'),
    'author-raw': scalarOrBlank(lines, range, 'author-raw'),
    status: scalarOrBlank(lines, range, 'status'),
    criticality: scalarOrBlank(lines, range, 'criticality'),
    'automation-suggestion': scalarOrBlank(lines, range, 'automation-suggestion'),
    action: scalarOrBlank(lines, range, 'action'),
    'pending-reply': scalarOrBlank(lines, range, 'pending-reply'),
    'resolve-on-apply': scalarOrBlank(lines, range, 'resolve-on-apply'),
    title: (lines[range.start] as string).slice(4).trim(),
    'similar-to': similarToOrBlank(lines, range),
  }));

// Bullets avoid relying on column/tab alignment, which breaks once field values vary in width.
export const formatRows = (rows: readonly ListRow[]): string =>
  rows
    .map((row) =>
      [
        `- id: ${row.id}`,
        `  title: ${row.title}`,
        `  author-raw: ${row['author-raw']}`,
        `  status: ${row.status}`,
        `  criticality: ${row.criticality}`,
        `  automation-suggestion: ${row['automation-suggestion']}`,
        `  action: ${row.action}`,
        `  pending-reply: ${row['pending-reply']}`,
        `  resolve-on-apply: ${row['resolve-on-apply']}`,
        `  similar-to: ${row['similar-to']}`,
      ].join('\n'),
    )
    .join('\n');

export const readField = (lines: readonly string[], f: FieldLocation, joined: boolean): string => {
  if (f.kind === 'scalar') {
    return f.suffix;
  }
  const content = lines.slice(f.contentStart, f.contentEnd);
  if (f.kind === 'block') {
    const block = content.map((l) => (l.startsWith('  ') ? l.slice(2) : l)).join('\n');
    return joined ? joinParagraphs(block) : block;
  }
  return content.map((l) => l.replace(LIST_ITEM_RE, '')).join('\n');
};

// Replaces the field's own line and its content with `replacement`, returning new lines.
export const replaceField = (
  lines: readonly string[],
  f: FieldLocation,
  replacement: readonly string[],
): readonly string[] => [
  ...lines.slice(0, f.lineIdx),
  ...replacement,
  ...lines.slice(f.contentEnd),
];

export const blockLines = (field: string, value: string): readonly string[] => [
  `${field}: |`,
  ...value.split('\n').map((l) => (l === '' ? '' : `  ${l}`)),
];

export const listLines = (field: string, value: string): readonly string[] => [
  `${field}:`,
  ...value
    .split('\n')
    .filter((l) => l.trim() !== '')
    .map((l) => `  - ${l}`),
];
