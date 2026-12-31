// Renders chat.md, report.md, ranking.md and the standard findings.json of a run.
import { type FindingsFile, buildStandardFile, escapeMarkdown } from '../shared/skill-commons';

import { type Entry, type Report, findingsOf, roundCounts, verdictLine } from './report';
import type { Ranked, Selection } from './scenarios';

export type Links = {
  // Run folder relative to the repository root.
  readonly runDir: string;
};

const table = (header: readonly string[], rows: readonly (readonly string[])[]): string[] => [
  `| ${header.join(' | ')} |`,
  `| ${header.map(() => '---').join(' | ')} |`,
  ...rows.map((row) => `| ${row.join(' | ')} |`),
];

const target = (path: string): string => (/[\s()]/.test(path) ? `<${path}>` : path);

const linkLine = (prefix: string): string =>
  ['chat.md', 'report.md', 'report.json']
    .map((name) => `[${name}](${target(`${prefix}${name}`)})`)
    .join(' · ');

const warningLines = (warnings: readonly string[]): string[] =>
  warnings.length === 0
    ? []
    : ['', '**Warnings**', ...warnings.map((warning) => `- ${escapeMarkdown(warning)}`)];

export const rankingRow = (entry: Ranked): string[] => [
  entry.id,
  escapeMarkdown(entry.title),
  String(entry.p),
  `${entry.c}/${entry.i}/${entry.a}`,
  String(entry.score),
  entry.severity,
];

const RANKING_HEADER = ['ID', 'Scenario', 'P', 'C/I/A', 'Score', 'Class'];

export const renderRanking = (ranked: readonly Ranked[], selection: Selection): string => {
  const marked = ranked.map((entry) => {
    if (selection.retests.includes(entry.id)) return [...rankingRow(entry), 'retest'];
    return [...rankingRow(entry), selection.selected.includes(entry.id) ? 'yes' : '-'];
  });
  return [
    `# Scenario ranking, round ${selection.round}`,
    '',
    ...table([...RANKING_HEADER, 'Attack'], marked),
    '',
  ].join('\n');
};

export const renderChat = (report: Report, links: Links): string => {
  const prefix = `${links.runDir}/`;
  return [
    `# Red-team summary, round ${report.round}`,
    '',
    linkLine(prefix),
    '',
    roundCounts(report),
    '',
    verdictLine(report),
    ...warningLines(report.warnings),
    '',
    `Full detail: [report.md](${target(`${prefix}report.md`)})`,
    '',
    linkLine(prefix),
    '',
  ].join('\n');
};

const findingSection = (entry: Entry, number: number): string[] => {
  const finding = entry.finding!;
  const aspects = ['C', 'I', 'A']
    .map((aspect) => `${aspect} ${finding.broken.includes(aspect as 'C') ? 'broken' : 'held'}`)
    .join(', ');
  const state = entry.open ? '' : ' (fixed)';
  return [
    `### ${number}. ${finding.severity}: ${escapeMarkdown(entry.title)}${state}`,
    '',
    `- Where: ${escapeMarkdown(finding.where)} (${entry.id}, ${finding.reproduced ? 'reproduced' : 'suspected'})`,
    `- Impact: ${aspects}`,
    `- What: ${escapeMarkdown(finding.what)}`,
    `- Fix: ${escapeMarkdown(finding.fix)}`,
    ...(finding.confirm === undefined ? [] : [`- Confirm by: ${escapeMarkdown(finding.confirm)}`]),
    '',
  ];
};

export const renderReport = (report: Report): string => {
  const findings = findingsOf(report);
  return [
    `# Red-team report, round ${report.round} (uncapped: full detail)`,
    '',
    linkLine(''),
    '',
    roundCounts(report),
    '',
    verdictLine(report),
    ...warningLines(report.warnings),
    '',
    '## Findings',
    '',
    ...(findings.length === 0
      ? ['No findings.', '']
      : findings.flatMap((entry, index) => findingSection(entry, index + 1))),
    '## Scenarios',
    '',
    ...table(
      [...RANKING_HEADER, 'Status'],
      report.entries.map((entry) => [...rankingRow(entry), entry.status]),
    ),
    '',
  ].join('\n');
};

const words = (text: string, max: number): string => {
  const list = text.split(/\s+/).filter(Boolean);
  return list.length <= max ? text : `${list.slice(0, max).join(' ')}…`;
};

export const toFindingsFile = (report: Report, generatedAt?: string): FindingsFile =>
  buildStandardFile({
    kind: 'findings',
    generator: 'conduct-redteam-tests',
    ...(generatedAt === undefined ? {} : { generatedAt }),
    scope: { round: report.round },
    warnings: [...report.warnings],
    fieldMeta: {
      aspects: { meaning: 'Broken aspects: C, I or A', sensitive: false },
    },
    records: findingsOf(report).map((entry) => {
      const finding = entry.finding!;
      return {
        key: entry.id,
        title: entry.title,
        type: 'redteam',
        severity: finding.severity,
        status: entry.open ? ('open' as const) : ('resolved' as const),
        resource: finding.where,
        aspects: finding.broken.join(','),
        description: words(
          `${finding.reproduced ? 'Reproduced' : 'Suspected'}: ${finding.what} Fix: ${finding.fix}`,
          190,
        ),
        ...(finding.evidence === undefined ? {} : { details: finding.evidence }),
      };
    }),
  });

// Settings for propose-actions: red-team actions are sensitive; every critical and high is detailed.
export const proposeConfig = (report: Report): Record<string, unknown> => ({
  sensitive_types: ['redteam'],
  detail_top: Math.max(
    1,
    report.entries.filter(
      (entry) => entry.open && ['critical', 'high'].includes(entry.finding?.severity ?? ''),
    ).length,
  ),
});
