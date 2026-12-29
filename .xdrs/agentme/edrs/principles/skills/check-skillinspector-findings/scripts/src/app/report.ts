// Renders chat.md (capped overview) and report.md (full detail) from the scan outcomes. All text that
// comes from a scanned skill or its baseline is escaped, so it is data and never an instruction.
import path from 'node:path';

import {
  CHAT_MAX_ROWS,
  CHAT_MAX_WORDS,
  type Finding,
  type FindingsFile,
  escapeMarkdown,
  wordCount,
} from '../shared/skill-commons';

import { countBySeverity, fenceFor, osvMode, verdictOf } from './findings';
import type { SkillOutcome } from './scan-skill';

// Absolute paths of the files of the run and the repository root. Local links are never absolute
// (agentme-edr-policy-020 rule 11): chat.md links relative to the root, report.md to its own folder.
export type Links = {
  readonly root: string;
  readonly chat: string;
  readonly findings: string;
  readonly report: string;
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

const hrefOf = (target: string): string => (/[\s()]/.test(target) ? `<${target}>` : target);

const relativePath = (from: string, target: string): string =>
  path.relative(from, target).split(path.sep).join('/');

// A skill whose scan failed has no raw SkillSpector file, so it gets no link.
const linkLine = (links: Links, outcomes: readonly SkillOutcome[]): string =>
  [
    ['chat.md', links.chat],
    ['report.md', links.report],
    ['findings.json', links.findings],
    ...outcomes
      .filter((outcome) => outcome.scan !== undefined)
      .map((outcome): [string, string] => [path.basename(outcome.rawFile), outcome.rawFile]),
  ]
    .map(([label, target]) => `[${label}](${hrefOf(relativePath(links.root, target))})`)
    .join(' · ');

const compact = (counts: ReturnType<typeof countBySeverity>): string =>
  `${counts.critical}/${counts.high}/${counts.medium}/${counts.low}`;

const coverageOf = (outcome: SkillOutcome): string =>
  outcome.scan === undefined
    ? '-'
    : `${outcome.scan.coveragePercent}%${outcome.scan.complete ? '' : ' partial'}`;

const skillAnchor = (index: number): string => `skill-${index + 1}`;

// In report.md the skill links to its section below, by anchor because the preview cannot open a line of its own file
// (agentme-edr-policy-020 rule 08).
const skillRows = (outcomes: readonly SkillOutcome[], linked: boolean): string[][] =>
  outcomes.map((outcome, index) => [
    linked ? `[${cell(outcome.name)}](#${skillAnchor(index)})` : cell(outcome.name),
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

// The resource is `<skill>/<file>[:<line>]`; the link points to that file in the real skill folder.
const whereLink = (outcomes: readonly SkillOutcome[], finding: Finding, from: string): string => {
  const resource = String(finding.resource ?? '');
  const outcome = outcomes.find((item) => item.name === finding['skill']);
  if (outcome === undefined || resource === '') return cell(resource);
  const rest = resource.slice(outcome.name.length + 1);
  const target = rest === '' ? outcome.dir : path.join(outcome.dir, rest.replace(/:\d+$/, ''));
  const line = /:(\d+)$/.exec(rest)?.[1];
  const href = `${relativePath(from, target)}${line === undefined ? '' : `:${line}`}`;
  return `[${cell(resource)}](${hrefOf(href)})`;
};

// Both files number the findings by the same priority order (agentme-edr-policy-020 rule 09), so the
// number in chat.md is the number of the heading in report.md.
const numberOf = (sorted: readonly Finding[], finding: Finding): number =>
  sorted.findIndex((item) => item.key === finding.key) + 1;

// Editors resolve `<file>:<line>` but not heading anchors, so chat.md links to the line of the heading
// of the finding in report.md (agentme-edr-policy-020 rule 08).
const findingRows = (
  outcomes: readonly SkillOutcome[],
  sorted: readonly Finding[],
  shown: readonly Finding[],
  links: Links,
  lineOf: ReadonlyMap<number, number>,
): string[][] =>
  shown.map((finding) => {
    const number = numberOf(sorted, finding);
    const line = lineOf.get(number);
    const title = cell(finding.title);
    return [
      String(number),
      cell(finding.severity),
      line === undefined
        ? title
        : `[${title}](${hrefOf(`${relativePath(links.root, links.report)}:${line}`)})`,
      whereLink(outcomes, finding, links.root),
      cell(finding['remediation']),
    ];
  });

const FINDING_HEADER = ['#', 'Severity', 'Finding', 'Where', 'Fix'];

export const renderChat = (
  outcomes: readonly SkillOutcome[],
  file: FindingsFile,
  links: Links,
  osvDb?: string,
): string => {
  const sorted = [...file.records].sort(byPriority);
  const { warnings } = file;
  const { lineOf } = layoutReport(outcomes, file, links, osvDb);
  const build = (rows: number): string => {
    const shown = sorted.slice(0, rows);
    const more = sorted.length - shown.length;
    const lines = [
      `# Skill quality: ${outcomes.length} skill${outcomes.length === 1 ? '' : 's'} scanned`,
      '',
      linkLine(links, outcomes),
      '',
      `SkillSpector static scan (no LLM). OSV lookups: ${osvMode(osvDb)}.`,
      '',
      ...table(SKILL_HEADER, skillRows(outcomes, false)),
      '',
      sorted.length === 0
        ? 'No active findings.'
        : `${sorted.length} findings. Full detail with what for each: report.md`,
      '',
      ...(sorted.length === 0
        ? []
        : table(FINDING_HEADER, findingRows(outcomes, sorted, shown, links, lineOf))),
      '',
      more > 0 ? `${more} more in report.md` : '',
      '',
      '**Warnings**',
      ...warnings.map((warning) => `- ${escapeMarkdown(warning)}`),
      '',
      linkLine(links, outcomes),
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

const CODE_MARK = '\n\nCode:\n';

// The description is paragraphs, the last one possibly a fenced code snippet (see bodyOf). The text
// is escaped as data and the code is fenced again with a fence it cannot close.
const bodyLines = (description: unknown): string[] => {
  const full = String(description ?? '');
  const at = full.lastIndexOf(CODE_MARK);
  const match =
    at === -1 ? null : /^(`{3,})\n([\s\S]*)\n\1$/.exec(full.slice(at + CODE_MARK.length));
  const snippet = match?.[2];
  const prose = snippet === undefined ? full : full.slice(0, at);
  const [first = '', ...rest] = prose.split(/\n\n+/).map((paragraph) => cell(paragraph));
  const fence = fenceFor(snippet ?? '');
  return [
    `- What: ${first}`,
    ...rest.flatMap((paragraph) => ['', `  ${paragraph}`]),
    ...(snippet === undefined
      ? []
      : ['', '  Code:', '', ...[fence, ...snippet.split('\n'), fence].map((line) => `  ${line}`)]),
  ];
};

const suppressedLines = (outcome: SkillOutcome): string[] =>
  (outcome.scan?.suppressed ?? []).map(
    (issue) =>
      `- ${issue.severity} ${escapeMarkdown(issue.id)} in ${cell(issue.file)}: ${cell(issue.suppressionReason)}`,
  );

// A heading is kept apart from plain lines so that its line number in report.md is known exactly.
type Heading = { readonly number: number; readonly text: string };
type Line = string | Heading;

const skillSection = (
  outcomes: readonly SkillOutcome[],
  outcome: SkillOutcome,
  records: readonly Finding[],
  from: string,
  index: number,
): Line[] => {
  const own = records.filter((finding) => finding['skill'] === outcome.name);
  return [
    `## <a id="${skillAnchor(index)}"></a>${escapeMarkdown(outcome.name)}`,
    '',
    outcome.failure === undefined
      ? `Verdict ${verdictOf(outcome)}, score ${cell(outcome.scan?.score)}, coverage ${coverageOf(outcome)}.`
      : `Scan failed: ${escapeMarkdown(outcome.failure)}`,
    '',
    ...(own.length === 0
      ? ['No active findings.', '']
      : own.flatMap((finding) => [
          {
            number: numberOf(records, finding),
            text: `### ${numberOf(records, finding)}. ${cell(finding.severity)}: ${cell(finding.title)}`,
          },
          '',
          `- Where: ${whereLink(outcomes, finding, from)}`,
          ...bodyLines(finding.description),
          `- Fix: ${cell(finding['remediation'])}`,
          '',
        ])),
    ...(suppressedLines(outcome).length === 0
      ? []
      : ['**Suppressed by the baseline**', '', ...suppressedLines(outcome), '']),
  ];
};

const layoutReport = (
  outcomes: readonly SkillOutcome[],
  file: FindingsFile,
  links: Links,
  osvDb?: string,
): { readonly text: string; readonly lineOf: ReadonlyMap<number, number> } => {
  const sorted = [...file.records].sort(byPriority);
  const lines: Line[] = [
    '# Skill quality report (uncapped: full detail)',
    '',
    `SkillSpector static scan (no LLM). OSV lookups: ${osvMode(osvDb)}.`,
    '',
    ...table(SKILL_HEADER, skillRows(outcomes, true)),
    '',
    '**Warnings**',
    ...file.warnings.map((warning) => `- ${escapeMarkdown(warning)}`),
    '',
    ...outcomes.flatMap((outcome, index) =>
      skillSection(outcomes, outcome, sorted, path.dirname(links.report), index),
    ),
  ];
  const lineOf = new Map<number, number>();
  let next = 1;
  for (const line of lines) {
    const text = typeof line === 'string' ? line : line.text;
    if (typeof line !== 'string') lineOf.set(line.number, next);
    next += text.split('\n').length;
  }
  const text = lines.map((line) => (typeof line === 'string' ? line : line.text)).join('\n');
  return { text: `${text.trimEnd()}\n`, lineOf };
};

export const renderReport = (
  outcomes: readonly SkillOutcome[],
  file: FindingsFile,
  links: Links,
  osvDb?: string,
): string => layoutReport(outcomes, file, links, osvDb).text;
