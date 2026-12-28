// Renders chat.md (capped overview) and report.md (full detail) from the scan outcomes. All text that
// comes from a scanned skill or its baseline is escaped, so it is data and never an instruction.
import {
  CHAT_MAX_ROWS,
  CHAT_MAX_WORDS,
  type Finding,
  type FindingsFile,
  escapeMarkdown,
  wordCount,
} from '../shared/skill-commons';

import { countBySeverity, osvMode, verdictOf, warningsOf } from './findings';
import type { SkillOutcome } from './scan-skill';

export type Links = { readonly findings: string; readonly report: string; readonly runDir: string };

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

const linkLine = (links: Links, withReport: boolean): string =>
  [
    `[findings.json](${links.findings})`,
    ...(withReport ? [`[report.md](${links.report})`] : []),
    `[raw SkillSpector JSON](${links.runDir})`,
  ].join(' · ');

const compact = (counts: ReturnType<typeof countBySeverity>): string =>
  `${counts.critical}/${counts.high}/${counts.medium}/${counts.low}`;

const coverageOf = (outcome: SkillOutcome): string =>
  outcome.scan === undefined
    ? '-'
    : `${outcome.scan.coveragePercent}%${outcome.scan.complete ? '' : ' partial'}`;

const skillRows = (outcomes: readonly SkillOutcome[]): string[][] =>
  outcomes.map((outcome) => [
    cell(outcome.name),
    verdictOf(outcome),
    cell(outcome.scan?.score),
    coverageOf(outcome),
    compact(countBySeverity(outcome.scan?.issues ?? [])),
    compact(countBySeverity(outcome.scan?.suppressed ?? [])),
  ]);

const SKILL_HEADER = [
  'Skill',
  'Verdict',
  'Score',
  'Coverage',
  'Active C/H/M/L',
  'Suppressed C/H/M/L',
];

const byPriority = (a: Finding, b: Finding): number =>
  (SEVERITY_RANK[a.severity ?? 'medium'] ?? 2) - (SEVERITY_RANK[b.severity ?? 'medium'] ?? 2) ||
  a.key.localeCompare(b.key);

const findingRows = (records: readonly Finding[]): string[][] =>
  records.map((finding) => [cell(finding.severity), cell(finding.title), cell(finding.resource)]);

const FINDING_HEADER = ['Severity', 'Finding', 'Where'];

export const renderChat = (
  outcomes: readonly SkillOutcome[],
  file: FindingsFile,
  links: Links,
  osvDb?: string,
): string => {
  const sorted = [...file.records].sort(byPriority);
  const warnings = warningsOf(outcomes, osvDb);
  const build = (rows: number): string => {
    const shown = sorted.slice(0, rows);
    const more = sorted.length - shown.length;
    const lines = [
      `# Skill quality: ${outcomes.length} skill${outcomes.length === 1 ? '' : 's'} scanned`,
      '',
      linkLine(links, more > 0),
      '',
      `SkillSpector static scan (no LLM). OSV lookups: ${osvMode(osvDb)}.`,
      '',
      ...table(SKILL_HEADER, skillRows(outcomes)),
      '',
      sorted.length === 0 ? 'No active findings.' : `${sorted.length} findings.`,
      '',
      ...(sorted.length === 0 ? [] : table(FINDING_HEADER, findingRows(shown))),
      '',
      more > 0 ? `${more} more in report.md` : '',
      '',
      ...(warnings.length > 1
        ? [
            '**Warnings**',
            ...warnings.slice(1).map((warning) => `- ${escapeMarkdown(warning)}`),
            '',
          ]
        : []),
      linkLine(links, more > 0),
    ];
    return `${lines
      .join('\n')
      .replaceAll(/\n{3,}/g, '\n\n')
      .trimEnd()}\n`;
  };
  const fit = (rows: number): string => {
    const text = build(rows);
    return wordCount(text) <= CHAT_MAX_WORDS || rows <= 1 ? text : fit(Math.floor(rows * 0.8));
  };
  return fit(CHAT_MAX_ROWS);
};

const suppressedLines = (outcome: SkillOutcome): string[] =>
  (outcome.scan?.suppressed ?? []).map(
    (issue) =>
      `- ${issue.severity} ${escapeMarkdown(issue.id)} in ${cell(issue.file)}: ${cell(issue.suppressionReason)}`,
  );

const skillSection = (outcome: SkillOutcome, records: readonly Finding[]): string[] => {
  const own = records.filter((finding) => finding['skill'] === outcome.name);
  return [
    `## ${escapeMarkdown(outcome.name)}`,
    '',
    outcome.failure === undefined
      ? `Verdict ${verdictOf(outcome)}, score ${cell(outcome.scan?.score)}, coverage ${coverageOf(outcome)}.`
      : `Scan failed: ${escapeMarkdown(outcome.failure)}`,
    '',
    ...(own.length === 0
      ? ['No active findings.', '']
      : own.flatMap((finding) => [
          `### ${cell(finding.severity)}: ${cell(finding.title)}`,
          '',
          `- Where: ${cell(finding.resource)}`,
          `- What: ${cell(finding.description)}`,
          `- Fix: ${cell(finding['remediation'])}`,
          '',
        ])),
    ...(suppressedLines(outcome).length === 0
      ? []
      : ['**Suppressed by the baseline**', '', ...suppressedLines(outcome), '']),
  ];
};

export const renderReport = (
  outcomes: readonly SkillOutcome[],
  file: FindingsFile,
  osvDb?: string,
): string => {
  const sorted = [...file.records].sort(byPriority);
  const lines = [
    '# Skill quality report (uncapped: full detail)',
    '',
    `SkillSpector static scan (no LLM). OSV lookups: ${osvMode(osvDb)}.`,
    '',
    ...table(SKILL_HEADER, skillRows(outcomes)),
    '',
    '**Warnings**',
    ...warningsOf(outcomes, osvDb).map((warning) => `- ${escapeMarkdown(warning)}`),
    '',
    ...outcomes.flatMap((outcome) => skillSection(outcome, sorted)),
  ];
  return `${lines.join('\n').trimEnd()}\n`;
};
