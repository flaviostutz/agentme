// Overview of findings.json for chat: most severe first, capped, with the "N more" line
// (agentme-edr-policy-020 rule 04). Text from the file is escaped, so it is never read as Markdown.
import {
  CHAT_MAX_ROWS,
  CHAT_MAX_WORDS,
  type Finding,
  type FindingsFile,
  escapeMarkdown,
  wordCount,
} from '../shared/skill-commons';

export type ChatOptions = {
  readonly maxRows?: number;
  readonly maxWords?: number;
  // File named in the "N more in <file>" line.
  readonly reportName?: string;
};

const SEVERITY_RANK: Readonly<Record<string, number>> = {
  critical: 0,
  high: 1,
  medium: 2,
  low: 3,
  info: 4,
};

const cell = (value: unknown): string =>
  value === undefined || value === null || value === '' ? '-' : escapeMarkdown(String(value));

const table = (header: readonly string[], rows: readonly string[][]): string[] => [
  `| ${header.join(' | ')} |`,
  `| ${header.map(() => '---').join(' | ')} |`,
  ...rows.map((row) => `| ${row.join(' | ')} |`),
];

const warningLines = (warnings: readonly string[]): string[] =>
  warnings.length === 0
    ? []
    : ['**Warnings**', ...warnings.map((warning) => `- ${escapeMarkdown(warning)}`), ''];

const byPriority = (a: Finding, b: Finding): number =>
  (SEVERITY_RANK[a.severity ?? 'medium'] ?? 2) - (SEVERITY_RANK[b.severity ?? 'medium'] ?? 2) ||
  (a.target_date ?? '9999').localeCompare(b.target_date ?? '9999') ||
  a.key.localeCompare(b.key);

export const renderFindingsChat = (file: FindingsFile, options: ChatOptions = {}): string => {
  const reportName = options.reportName ?? 'report.md';
  const sorted = [...file.records].sort(byPriority);
  const build = (rows: number): string => {
    const shown = sorted.slice(0, rows);
    const lines = [
      `# Findings by ${escapeMarkdown(file.generator)}`,
      '',
      `${sorted.length} findings. Generated ${escapeMarkdown(file.generated_at)}.`,
      '',
      ...warningLines(file.warnings),
      ...table(
        ['Severity', 'Finding', 'Status', 'Target date', 'Resource'],
        shown.map((finding) => [
          cell(finding.severity),
          cell(finding.title),
          cell(finding.status ?? 'open'),
          cell(finding.target_date),
          cell(finding.resource),
        ]),
      ),
      '',
      sorted.length > shown.length ? `${sorted.length - shown.length} more in ${reportName}` : '',
    ];
    return `${lines.join('\n').trimEnd()}\n`;
  };
  const fit = (rows: number): string => {
    const text = build(rows);
    return wordCount(text) <= (options.maxWords ?? CHAT_MAX_WORDS) || rows <= 1
      ? text
      : fit(Math.floor(rows * 0.8));
  };
  return fit(options.maxRows ?? CHAT_MAX_ROWS);
};
