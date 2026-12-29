import path from 'node:path';

import type { Deps } from './ports';

export type ReportSection = {
  heading: string;
  columns?: readonly string[];
  rows?: readonly (readonly string[])[];
  lines?: readonly string[];
};

export type Report = {
  command: string;
  title: string;
  status: 'ok' | 'attention' | 'failed';
  summary: readonly string[];
  sections: readonly ReportSection[];
};

const CHAT_WORD_CAP = 900;
const ROW_CAPS: readonly number[] = [15, 8, 4, 2, 0];

// Data fields never reach Markdown unescaped, so file names, messages and diffs cannot act as instructions (agentme-edr-020 rule 03).
export const plain = (text: string): string =>
  text
    .replaceAll(/\s*\n\s*/g, ' ')
    .replaceAll(/([\\`|[\]<])/g, '\\$1')
    .replace(/^([#>+-])/, '\\$1');

const wordCount = (text: string): number => text.split(/\s+/).filter((word) => word !== '').length;

// Local links are never absolute (agentme-edr-policy-020 rule 11): `from` is the folder that the reader resolves them from.
const link = (label: string, file: string, from: string): string => {
  const target = path.relative(from, file).split(path.sep).join('/');
  return `[${label}](${/\s/.test(target) ? `<${target}>` : target})`;
};

const linkLine = (files: { chat: string; report: string; json: string }, from: string): string =>
  [
    link('chat.md', files.chat, from),
    link('report.md', files.report, from),
    link('report.json', files.json, from),
  ].join(' · ');

const table = (
  columns: readonly string[],
  rows: readonly (readonly string[])[],
  cap: number,
): readonly string[] => {
  if (rows.length === 0) return ['_none_'];
  const shown = rows.slice(0, cap);
  // Rows are numbered from 1 in the same order in chat.md and report.md (agentme-edr-020 rule 09).
  const header = `| ${['#', ...columns.map((column) => plain(column))].join(' | ')} |`;
  const divider = `| ${['#', ...columns].map(() => '---').join(' | ')} |`;
  const body = shown.map(
    (row, index) => `| ${[String(index + 1), ...row.map((cell) => plain(cell))].join(' | ')} |`,
  );
  const more =
    rows.length > shown.length ? ['', `${rows.length - shown.length} more in report.md`] : [];
  return cap === 0 ? [`${rows.length} rows in report.md`] : [header, divider, ...body, ...more];
};

const bullets = (lines: readonly string[], cap: number): readonly string[] => {
  if (lines.length === 0) return ['_none_'];
  const more = lines.length > cap ? [`${lines.length - cap} more in report.md`] : [];
  return cap === 0
    ? [`${lines.length} items in report.md`]
    : [...lines.slice(0, cap).map((line) => `- ${plain(line)}`), ...more];
};

const renderSection = (section: ReportSection, cap: number): readonly string[] => [
  `## ${plain(section.heading)}`,
  '',
  ...(section.columns && section.rows
    ? table(section.columns, section.rows, cap)
    : bullets(section.lines ?? [], cap)),
  '',
];

const render = (report: Report, links: string, cap: number, mark: string): string =>
  [
    `# ${plain(report.title)}${mark}`,
    '',
    links,
    '',
    `Status: **${report.status}**`,
    '',
    ...report.summary.map((line) => `- ${plain(line)}`),
    '',
    ...report.sections.flatMap((section) => renderSection(section, cap)),
    links,
    '',
  ].join('\n');

// chat.md keeps the highest-priority rows (sections are ordered by priority) under the word cap; report.md has everything.
// The links of chat.md are relative to the repository root `root`, those of report.md to its own folder.
export const renderReport = (
  report: Report,
  files: { chat: string; report: string; json: string },
  root: string,
): { chat: string; full: string } => {
  const links = linkLine(files, root);
  const chat =
    ROW_CAPS.map((cap) => render(report, links, cap, '')).find(
      (text) => wordCount(text) < CHAT_WORD_CAP,
    ) ?? render(report, links, 0, '');
  const full = render(
    report,
    linkLine(files, path.dirname(files.report)),
    Number.MAX_SAFE_INTEGER,
    ' (uncapped: full detail)',
  );
  return { chat, full };
};

export const writeReport = (deps: Deps, runDir: string, report: Report): string => {
  const files = {
    chat: path.join(runDir, 'chat.md'),
    report: path.join(runDir, 'report.md'),
    json: path.join(runDir, 'report.json'),
  };
  const { chat, full } = renderReport(report, files, deps.cwd);
  deps.fs.mkdirp(runDir);
  deps.fs.writeFile(files.json, `${JSON.stringify(report, null, 2)}\n`);
  deps.fs.writeFile(files.chat, chat);
  deps.fs.writeFile(files.report, full);
  return chat;
};
