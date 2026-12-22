// Mechanical renderers of chat.md and actions.md (agentme-edr-policy-020 rules 03 and 04). Text
// from the files is data: it is escaped, so it is never read as Markdown or as an instruction.
import {
  CHAT_MAX_ROWS,
  CHAT_MAX_WORDS,
  escapeMarkdown,
  redactRecord,
  wordCount,
} from '../shared/skill-commons';
import type { Action, ActionsFile } from '../shared/skill-commons';

import { URGENCY_ICON } from './standard-rules';

const cell = (value: unknown): string =>
  value === undefined || value === null || value === '' ? '-' : escapeMarkdown(String(value));

const table = (header: string[], rows: string[][]): string[] => [
  `| ${header.join(' | ')} |`,
  `| ${header.map(() => '---').join(' | ')} |`,
  ...rows.map((row) => `| ${row.join(' | ')} |`),
];

const groupBy = <T>(items: readonly T[], read: (item: T) => string): [string, T[]][] => {
  const groups = new Map<string, T[]>();
  for (const item of items) groups.set(read(item), [...(groups.get(read(item)) ?? []), item]);
  return [...groups.entries()];
};

const warningLines = (warnings: readonly string[]): string[] =>
  warnings.length === 0
    ? []
    : ['**Warnings**', ...warnings.map((w) => `- ${escapeMarkdown(w)}`), ''];

const refsOf = (action: Action): string => {
  const shown = action.findings.slice(0, 3).map((ref) => escapeMarkdown(ref.key));
  const more = action.findings.length - shown.length;
  return more > 0 ? `${shown.join(', ')} +${more}` : shown.join(', ');
};

export type ChatOptions = {
  maxRows?: number;
  // File named in the "N more in <file>" line.
  reportName?: string;
  maxWords?: number;
};

const chatOnce = (
  file: ActionsFile,
  ordered: Action[],
  maxRows: number,
  reportName: string,
): string => {
  const shown = ordered.slice(0, maxRows);
  const counts = (['now', 'then', 'later'] as const).map(
    (urgency) =>
      `${URGENCY_ICON[urgency]} ${ordered.filter((a) => (a.urgency ?? 'later') === urgency).length}`,
  );
  const position = new Map(ordered.map((action, index) => [action.key, index + 1]));
  const lines = [
    `# Action plan by ${escapeMarkdown(file.generator)}`,
    '',
    `${ordered.length} actions: ${counts.join(' · ')}. Generated ${escapeMarkdown(file.generated_at)}.`,
    '',
    ...warningLines(file.warnings),
    ...groupBy(shown, (action) => action.support_group ?? 'No support group').flatMap(
      ([group, items]) => [
        `## ${escapeMarkdown(group)}`,
        '',
        ...table(
          ['#', 'Status', 'Severity', 'Action', 'Est.', 'Target date', 'Findings'],
          items.map((action) => [
            String(position.get(action.key)),
            URGENCY_ICON[action.urgency ?? 'later'],
            cell(action.severity),
            cell(action.title),
            action.effort_days === undefined ? '-' : `${action.effort_days}d`,
            cell(action.target?.date ?? '-'),
            refsOf(action),
          ]),
        ),
        '',
      ],
    ),
    ordered.length > shown.length ? `${ordered.length - shown.length} more in ${reportName}` : '',
  ];
  return `${lines.join('\n').trimEnd()}\n`;
};

// chat.md of a plan: the first `maxRows` actions in the given order, fewer when the word cap
// would be exceeded, and a "N more in actions.md" line for the rest.
export const renderActionsChat = (file: ActionsFile, options: ChatOptions = {}): string => {
  const reportName = options.reportName ?? 'actions.md';
  const maxWords = options.maxWords ?? CHAT_MAX_WORDS;
  const ordered = file.records;
  const fit = (rows: number): string => {
    const text = chatOnce(file, ordered, rows, reportName);
    return wordCount(text) <= maxWords || rows <= 1 ? text : fit(Math.floor(rows * 0.8));
  };
  return fit(options.maxRows ?? CHAT_MAX_ROWS);
};

const section = (title: string, body: string | undefined): string[] =>
  body === undefined || body === '' ? [] : [`**${title}.** ${escapeMarkdown(body)}`, ''];

const listSection = (title: string, items: readonly string[] | undefined): string[] =>
  items === undefined || items.length === 0
    ? []
    : [`**${title}**`, ...items.map((item) => `- ${escapeMarkdown(item)}`), ''];

const stepsOf = (description: string | undefined): string[] => {
  const steps = (description ?? '')
    .split(/\r?\n/)
    .filter((line) => line.trim() !== '')
    .map((line) => escapeMarkdown(line.replace(/^\s*\d+[.)]\s*/, '')));
  return steps.length === 0
    ? []
    : ['**Steps**', ...steps.map((step, i) => `${i + 1}. ${step}`), ''];
};

const actionSection = (
  file: ActionsFile,
  action: Action,
  titles: Map<string, string>,
): string[] => {
  const visible = redactRecord(file, action).attributes as Action;
  return [
    `### ${URGENCY_ICON[visible.urgency ?? 'later']} ${escapeMarkdown(visible.title)}`,
    '',
    ...section('Severity', visible.severity),
    ...section('Summary', visible.executive_summary),
    ...section('Root cause', visible.root_cause),
    ...stepsOf(visible.description),
    ...(visible.affected_elements === undefined
      ? []
      : [
          '**Affected elements**',
          ...table(
            ['Element', 'Where', 'Change', 'Source'],
            visible.affected_elements.map((item) => [
              cell(item.element),
              cell(item.where),
              cell(item.change),
              cell(item.source),
            ]),
          ),
          '',
        ]),
    ...listSection(
      'How-to guides',
      visible.how_to_guides?.map(
        (guide) => `${guide.label}: ${guide.url}${guide.use ? ` (${guide.use})` : ''}`,
      ),
    ),
    ...section('How to test', visible.how_to_test),
    ...section(
      'Grounding',
      visible.grounding === undefined
        ? undefined
        : `${visible.grounding.level}. ${visible.grounding.reasoning ?? ''}`,
    ),
    ...section(
      'Effort',
      visible.effort_days === undefined
        ? undefined
        : `${visible.effort_days} days (${visible.effort_confidence ?? 'confidence not stated'}). ${visible.effort_assumptions ?? ''}`,
    ),
    ...section('Target date', visible.target?.date),
    ...listSection(
      'Depends on',
      visible.depends_on?.map((key) => titles.get(key) ?? key),
    ),
    ...section('Why', visible.depends_reason),
    ...listSection(
      'Related',
      visible.related?.map((key) => titles.get(key) ?? key),
    ),
    ...listSection('Doubts', visible.doubts),
    ...listSection('Not available', visible.not_available),
    ...listSection(
      'Findings closed',
      visible.findings.map((ref) => `${ref.producer}: ${ref.key}`),
    ),
    ...listSection('Changes against the previous plan', visible.changelog),
    ...(visible.assumed === undefined || visible.assumed.length === 0
      ? []
      : [`Assumed values: ${visible.assumed.join(', ')}.`, '']),
  ];
};

// actions.md: the full detail, uncapped. Sensitive and deny-listed attributes are left out.
export const renderActionsReport = (
  file: ActionsFile,
  resolved: readonly Action[] = [],
): string => {
  const titles = new Map(file.records.map((action) => [action.key, action.title]));
  const groups = groupBy(file.records, (action) => action.support_group ?? 'No support group');
  const lines = [
    `# Actions by ${escapeMarkdown(file.generator)} (uncapped: full detail)`,
    '',
    `Generated ${escapeMarkdown(file.generated_at)}. A proposal of actions: not a commitment and not evidence.`,
    '',
    ...warningLines(file.warnings),
    ...groups.flatMap(([group, items]) => [
      `## ${escapeMarkdown(group)}`,
      '',
      ...items.flatMap((action) => actionSection(file, action, titles)),
    ]),
    ...(resolved.length === 0
      ? []
      : [
          '## No longer pending (closed, deferred or reassigned; not necessarily fixed)',
          '',
          ...resolved.map((action) => `- ${escapeMarkdown(action.title)}`),
          '',
        ]),
  ];
  return `${lines.join('\n').trimEnd()}\n`;
};
