// Mechanical screens of the three commands (agentme-edr-020 rules 03, 04 and 08 to 10): a capped chat
// screen and an uncapped report with one numbered section per item. Text from the files is data and is escaped.
import nodePath from 'node:path';

import { CHAT_MAX_ROWS, escapeMarkdown } from '../shared/skill-commons';

const CELL_CHARS = 70;
const MAX_WARNINGS = 10;

export type Screen = {
  heading: string;
  // One line under the links, already escaped. It is the summary and the count line of the screen.
  summary: string;
  warnings: readonly string[];
  header: readonly string[];
  // Cells are already escaped: build them with cell() and itemCell(). The column `#` is added here.
  rows: readonly (readonly string[])[];
  // Index in `header` of the column with the status of the item and of the one with its title:
  // the screen shows `#`, the status and the title (linked to its section in the report) first.
  statusColumn: number;
  titleColumn: number;
  // Repository root: the local links of the chat are relative to it, the ones of the report to its own folder.
  rootDir: string;
  // Absolute paths of the written files, used for the links at the top and the bottom.
  chatPath: string;
  reportPath: string;
  dataPath: string;
};

// The full text of a cell: the chat table shortens it (see brief), the report keeps it.
export const cell = (value: string | number | undefined): string =>
  escapeMarkdown(value === undefined || value === '' ? '-' : String(value));

const brief = (text: string): string =>
  text.startsWith('[') || text.length <= CELL_CHARS ? text : `${text.slice(0, CELL_CHARS - 1)}…`;

// A work item id as a link when its URL is https.
export const itemCell = (id: number | undefined, url: string | undefined): string => {
  if (id === undefined) return '-';
  return url !== undefined && url.startsWith('https://')
    ? `[#${id}](${url.replaceAll(/[\s()]/g, encodeURIComponent)})`
    : `#${id}`;
};

const table = (header: readonly string[], rows: readonly (readonly string[])[]): string[] => [
  `| ${header.join(' | ')} |`,
  `| ${header.map(() => '---').join(' | ')} |`,
  ...rows.map((row) => `| ${row.join(' | ')} |`),
];

const hrefOf = (target: string): string => (/[\s()]/.test(target) ? `<${target}>` : target);

// A local link is never absolute (agentme-edr-020 rule 11): relative to `from`, the folder
// that the reader of the file resolves it from.
const relativePath = (from: string, target: string): string =>
  nodePath.relative(from, target).split(nodePath.sep).join('/');

const linksLine = (screen: Screen, from: string): string =>
  [
    ['chat', screen.chatPath],
    ['report', screen.reportPath],
    ['data', screen.dataPath],
  ]
    .map(([label, path]) => `[${label}](${hrefOf(relativePath(from, path))})`)
    .join(' | ');

const warningLines = (warnings: readonly string[], limit: number, reportName: string): string[] => {
  if (warnings.length === 0) return [];
  const shown = warnings.slice(0, limit).map((warning) => `- ${escapeMarkdown(warning)}`);
  const more = warnings.length - shown.length;
  return ['**Warnings**', ...shown, ...(more > 0 ? [`- ${more} more in ${reportName}`] : []), ''];
};

// Both files number the items by the row order of the screen (agentme-edr-020 rule 09).
const withNumber = (screen: Screen, row: readonly string[], position: number): string[] => {
  const rest = row.filter(
    (_, index) => index !== screen.statusColumn && index !== screen.titleColumn,
  );
  return [
    String(position + 1),
    row[screen.statusColumn] ?? '-',
    row[screen.titleColumn] ?? '-',
    ...rest,
  ];
};

const columnsOf = (screen: Screen): string[] => [
  '#',
  screen.header[screen.statusColumn] ?? '-',
  screen.header[screen.titleColumn] ?? '-',
  ...screen.header.filter(
    (_, index) => index !== screen.statusColumn && index !== screen.titleColumn,
  ),
];

// A heading is kept apart from plain lines so that its line number in the report is known exactly.
type Heading = { readonly position: number; readonly text: string };
type Line = string | Heading;

const itemSections = (screen: Screen): Line[] => {
  const columns = columnsOf(screen);
  return [
    '## Items',
    '',
    ...screen.rows.flatMap((row, position): Line[] => {
      const cells = withNumber(screen, row, position);
      return [
        { position, text: `### ${cells[0]}. ${cells[1]}: ${cells[2]}` },
        '',
        ...cells.slice(3).map((value, index) => `- ${columns[index + 3]}: ${value}`),
        '',
      ];
    }),
  ];
};

// The line of each item heading in the rendered report, so the chat links cannot drift from it.
const layoutReport = (screen: Screen): { text: string; lineOf: ReadonlyMap<number, number> } => {
  const reportName = screen.reportPath.split('/').at(-1) ?? 'the report';
  const lines: Line[] = [
    `# ${escapeMarkdown(screen.heading)} (uncapped: full detail)`,
    '',
    linksLine(screen, nodePath.dirname(screen.reportPath)),
    '',
    screen.summary,
    '',
    ...warningLines(screen.warnings, screen.warnings.length, reportName),
    ...(screen.rows.length === 0 ? ['Nothing to show.'] : itemSections(screen)),
  ];
  const lineOf = new Map<number, number>();
  let next = 1;
  for (const line of lines) {
    const text = typeof line === 'string' ? line : line.text;
    if (typeof line !== 'string') lineOf.set(line.position, next);
    next += text.split('\n').length;
  }
  const text = lines.map((line) => (typeof line === 'string' ? line : line.text)).join('\n');
  return { text: `${text.trimEnd()}\n`, lineOf };
};

const chatRow = (
  screen: Screen,
  row: readonly string[],
  position: number,
  line: number | undefined,
): string[] => {
  const cells = withNumber(screen, row, position).map((value) => brief(value));
  const title = cells[2] ?? '-';
  if (line !== undefined)
    cells[2] = `[${title}](${hrefOf(`${relativePath(screen.rootDir, screen.reportPath)}:${line}`)})`;
  return cells;
};

export const renderScreen = (screen: Screen): { chat: string; report: string } => {
  const reportName = screen.reportPath.split('/').at(-1) ?? 'the report';
  const { text: report, lineOf } = layoutReport(screen);
  const shown = screen.rows.slice(0, CHAT_MAX_ROWS);
  const more = screen.rows.length - shown.length;
  const chat = [
    `# ${escapeMarkdown(screen.heading)}`,
    '',
    linksLine(screen, screen.rootDir),
    '',
    screen.summary,
    '',
    ...(screen.rows.length === 0
      ? ['Nothing to show.']
      : table(
          columnsOf(screen),
          shown.map((row, position) => chatRow(screen, row, position, lineOf.get(position))),
        )),
    ...(more > 0 ? ['', `${more} more in ${reportName}`] : []),
    '',
    ...warningLines(screen.warnings, MAX_WARNINGS, reportName),
    linksLine(screen, screen.rootDir),
    '',
  ].join('\n');
  return { chat, report };
};
