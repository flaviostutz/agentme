// Mechanical screens of the three commands (agentme-edr-020 rules 03 and 04): a capped chat
// screen and an uncapped report. Text from the files is data and is escaped.
import { CHAT_MAX_ROWS, escapeMarkdown } from '../shared/skill-commons';

const CELL_CHARS = 70;
const MAX_WARNINGS = 10;

export type Screen = {
  heading: string;
  // One line under the heading, already escaped.
  summary: string;
  warnings: readonly string[];
  header: readonly string[];
  // Cells are already escaped: build them with cell() and itemCell().
  rows: readonly (readonly string[])[];
  // Absolute paths of the written files, used for the links at the top and the bottom.
  chatPath: string;
  reportPath: string;
  dataPath: string;
};

export const cell = (value: string | number | undefined): string => {
  const text = value === undefined || value === '' ? '-' : String(value);
  const escaped = escapeMarkdown(text);
  return escaped.length > CELL_CHARS ? `${escaped.slice(0, CELL_CHARS - 1)}…` : escaped;
};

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

const linksLine = (screen: Screen): string =>
  `[chat](${screen.chatPath}) | [report](${screen.reportPath}) | [data](${screen.dataPath})`;

const warningLines = (warnings: readonly string[], limit: number, reportName: string): string[] => {
  if (warnings.length === 0) return [];
  const shown = warnings.slice(0, limit).map((warning) => `- ${escapeMarkdown(warning)}`);
  const more = warnings.length - shown.length;
  return ['**Warnings**', ...shown, ...(more > 0 ? [`- ${more} more in ${reportName}`] : []), ''];
};

const base = (
  screen: Screen,
  rows: readonly (readonly string[])[],
  limits: { warnings: number; rows: number },
  reportName: string,
): string[] => {
  const shown = rows.slice(0, limits.rows);
  const more = rows.length - shown.length;
  return [
    linksLine(screen),
    '',
    `# ${escapeMarkdown(screen.heading)}`,
    '',
    screen.summary,
    '',
    ...warningLines(screen.warnings, limits.warnings, reportName),
    ...(rows.length === 0 ? ['Nothing to show.'] : table(screen.header, shown)),
    ...(more > 0 ? ['', `${more} more in ${reportName}`] : []),
  ];
};

export const renderScreen = (screen: Screen): { chat: string; report: string } => {
  const reportName = screen.reportPath.split('/').at(-1) ?? 'the report';
  const chat = [
    ...base(screen, screen.rows, { warnings: MAX_WARNINGS, rows: CHAT_MAX_ROWS }, reportName),
    '',
    linksLine(screen),
    '',
  ].join('\n');
  const report = [
    '(uncapped: full detail)',
    '',
    ...base(
      screen,
      screen.rows,
      { warnings: screen.warnings.length, rows: screen.rows.length },
      reportName,
    ),
    '',
  ].join('\n');
  return { chat, report };
};
