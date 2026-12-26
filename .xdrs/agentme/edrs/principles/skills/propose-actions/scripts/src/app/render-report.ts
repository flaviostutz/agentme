// actions.md: the full detail of the plan, uncapped, with the same group tables as chat.md.
import { CHANGELOG_SHOWN } from '../shared/constants';
import { escapeMarkdown, redactRecord, wordCount } from '../shared/skill-commons';
import type { Action } from '../shared/skill-commons';
import type { CandidateFinding } from '../shared/types';

import { countsOf } from './plan-links';
import { hintsSection } from './render-hints';
import {
  anchorOf,
  cell,
  changeOf,
  countsText,
  groupsOf,
  headingOf,
  listedOf,
  mdLink,
  rebase,
  relatedOf,
  rich,
  table,
  targetOf,
  urlOf,
} from './render-common';
import type { PlanContext } from './render-common';
import {
  actionRow,
  deltaLines,
  groupHeading,
  headerLines,
  noLongerPendingLines,
  positionOf,
  TABLE_HEADER,
} from './render-table';

const GROUNDING_LABEL: Readonly<Record<string, string>> = {
  grounded: 'Grounded (the procedure and values are stated by the references)',
  partial: 'Partially grounded (some steps or values are inferred or unknown)',
  needs_research: 'Needs research (no clear reference found to propose a fix)',
};

// One numbered step per line; a fenced snippet keeps its lines and is nested under its step.
export const stepsOf = (text: string | undefined): string[] => {
  const parts = (text ?? '').split(/(^|\n)[ \t]*(```[^\n]*\n[\s\S]*?\n[ \t]*```)/gu);
  return parts.flatMap((part, index) => {
    if (index % 3 === 2) return part.split('\n').map((line) => `   ${line.trimEnd()}`);
    if (index % 3 !== 0) return [];
    return part
      .split(/\s*\n\s*|\s+(?=\d+[.)]\s)/u)
      .map((line) => line.trim())
      .filter(Boolean)
      .map((line) => {
        const [, number = '', rest = line] = /^(\d+[.)])\s+(.*)$/u.exec(line) ?? [];
        return number === '' ? rich(rest) : `${number} ${rich(rest)}`;
      });
  });
};

const linkLine = (label: string, url: string, use: string | undefined, ctx: PlanContext): string =>
  `- ${mdLink(escapeMarkdown(label), rebase(url, ctx))}${use === undefined || use === '' ? '' : `: ${rich(use)}`}`;

const URL_LIKE = /^(https?:\/\/\S+|[\w./-]+\.\w+(#\S*)?)$/u;

const resourceLine = (value: string, ctx: PlanContext): string =>
  URL_LIKE.test(value) ? linkLine(value, value, undefined, ctx) : `- ${rich(value)}`;

const titleOf = (ctx: PlanContext, key: string): string =>
  escapeMarkdown(ctx.file.records.find((action) => action.key === key)?.title ?? key);

const numberLink = (number: string, url: string | undefined): string =>
  url === undefined ? `${cell(number)} (link unavailable)` : `[${cell(number)}](${urlOf(url)})`;

const findingRow = (finding: CandidateFinding, ctx: PlanContext): string[] => {
  const hidden = finding.type !== undefined && (ctx.sensitiveTypes ?? []).includes(finding.type);
  const label = String(finding.number ?? finding.key);
  return [
    numberLink(label, finding.url),
    cell(finding.type),
    cell(finding.system ?? finding.producer),
    cell(finding.severity),
    cell(finding.state ?? finding.status),
    cell(finding.target_date?.slice(0, 10)),
    hidden ? '-' : cell(finding.resource),
    hidden ? '-' : rich(finding.description),
  ];
};

const memberRows = (finding: CandidateFinding): string[][] =>
  (finding.members ?? []).map((member) => [
    `${cell(member.key)} (member of ${cell(finding.number ?? finding.key)})`,
    '-',
    '-',
    '-',
    '-',
    '-',
    '-',
    '-',
  ]);

const relatedTable = (ctx: PlanContext, action: Action): string[] => {
  const related = relatedOf(ctx, action);
  if (related.length === 0) return ['_No findings in this report._'];
  return table(
    ['Finding', 'Type', 'System', 'Severity', 'State', 'Target', 'Resource', 'Description'],
    related.flatMap((finding) => [findingRow(finding, ctx), ...memberRows(finding)]),
  );
};

// A finding number of an element becomes a link when the action lists that finding.
const elementFindings = (ctx: PlanContext, action: Action, numbers: readonly string[]): string => {
  if (numbers.length === 0) return '-';
  const urls = new Map(
    relatedOf(ctx, action).flatMap((finding) =>
      finding.url === undefined
        ? []
        : [
            [String(finding.number ?? finding.key), finding.url] as const,
            [finding.key, finding.url] as const,
          ],
    ),
  );
  return numbers
    .map((number) => {
      const url = urls.get(number);
      return url === undefined ? cell(number) : `[${cell(number)}](${urlOf(url)})`;
    })
    .join(', ');
};

const elementsTable = (ctx: PlanContext, action: Action): string[] =>
  table(
    ['Element', 'Where', 'Findings', 'Proposed change', 'Source'],
    (action.affected_elements ?? []).map((item) => [
      rich(item.element),
      rich(item.where),
      elementFindings(ctx, action, item.findings ?? []),
      rich(item.change),
      rich(item.source),
    ]),
  );

const bullets = (ctx: PlanContext, action: Action): string[] => {
  const own = countsOf(relatedOf(ctx, action));
  const change = changeOf(action);
  const titles = (keys: readonly string[]): string =>
    keys.map((key) => titleOf(ctx, key)).join('; ');
  return [
    `- **Target date:** ${targetOf(action)}`,
    ...(action.effort_days === undefined
      ? []
      : [
          `- **Estimate:** ${action.effort_days}d (${action.effort_confidence ?? 'unstated'} confidence)${action.effort_assumptions === undefined ? '' : `: ${rich(action.effort_assumptions)}`}`,
        ]),
    ...((action.depends_on ?? []).length === 0
      ? []
      : [`- **Depends on:** ${titles(action.depends_on ?? [])}: ${rich(action.depends_reason)}`]),
    `- **Findings closed:** ${countsText(own)}`,
    ...((action.unblocks ?? []).length === 0
      ? []
      : [`- **Unblocks:** ${titles(action.unblocks ?? [])}`]),
    ...(action.raised_from === undefined
      ? []
      : [
          `- **Status raised** because ${titleOf(ctx, action.raised_from)} depends on this action.`,
        ]),
    ...((action.related ?? []).length === 0
      ? []
      : [`- **Related actions:** ${titles(action.related ?? [])}`]),
    ...(change === null ? [] : [`- **Change since the previous run:** ${change}`]),
  ];
};

const analysis = (action: Action, ctx: PlanContext): string[] => {
  const level = action.grounding?.level;
  return [
    '#### Analysis',
    '',
    `**Grounding:** ${level === undefined ? 'not stated' : GROUNDING_LABEL[level]}. ${rich(action.grounding?.reasoning)}`,
    '',
    '**Resources**',
    '',
    ...((action.resources ?? []).length === 0
      ? ['- none documented']
      : (action.resources ?? []).map((value) => resourceLine(value, ctx))),
    '',
    `**Root cause:** ${rich(action.root_cause)}`,
    '',
    `**Grouping reasoning:** ${rich(action.grouping_reasoning)}`,
    '',
    `**Can the team do this?** ${rich(action.can_team_do_it)}`,
    '',
    `**Doubts:** ${(action.doubts ?? []).length === 0 ? 'none' : (action.doubts ?? []).map((item) => rich(item)).join('; ')}`,
    '',
    `**Not available:** ${(action.not_available ?? []).length === 0 ? 'none' : (action.not_available ?? []).map((item) => rich(item)).join('; ')}`,
  ];
};

export const renderAction = (ctx: PlanContext, source: Action, position: number): string[] => {
  const action = redactRecord(ctx.file, source).attributes as Action;
  const section = hintsSection(ctx, action);
  return [
    `### ${headingOf(action, position)}`,
    '',
    ...bullets(ctx, action),
    ...(action.executive_summary === undefined || action.executive_summary === ''
      ? []
      : ['', `**Executive summary:** ${rich(action.executive_summary)}`]),
    '',
    '**Description**',
    '',
    ...stepsOf(action.description),
    '',
    '**Affected Elements**',
    '',
    ...((action.affected_elements ?? []).length === 0
      ? ['- none documented']
      : elementsTable(ctx, action)),
    '',
    '**How-to guides**',
    '',
    ...((action.how_to_guides ?? []).length === 0
      ? ['- none documented']
      : (action.how_to_guides ?? []).map((guide) =>
          linkLine(guide.label, guide.url, guide.use, ctx),
        )),
    '',
    '**How to Test**',
    '',
    rich(action.how_to_test),
    '',
    ...analysis(action, ctx),
    ...(section.length === 0 ? [] : ['', ...section]),
    '',
    '#### Related Findings (closed when this action is done)',
    '',
    ...relatedTable(ctx, action),
    ...((action.changelog ?? []).length === 0
      ? []
      : [
          '',
          '**Changelog**',
          '',
          ...(action.changelog ?? [])
            .slice(0, ctx.changelogShown ?? CHANGELOG_SHOWN)
            .map((entry) => `- ${rich(entry)}`),
        ]),
  ];
};

type Limit = {
  section: string;
  field: string;
  read: (action: Action) => string;
};

const joined = (value: readonly string[] | undefined): string => (value ?? []).join(' ');

const LIMITS: readonly Limit[] = [
  {
    section: 'Details (chat.md table)',
    field: 'details',
    read: (a) => a.details ?? '',
  },
  {
    section: 'Executive summary',
    field: 'executive_summary',
    read: (a) => a.executive_summary ?? '',
  },
  {
    section: 'Description',
    field: 'description',
    read: (a) => a.description ?? '',
  },
  {
    section: 'Affected Elements',
    field: 'affected_elements',
    read: (a) =>
      (a.affected_elements ?? [])
        .map((item) => [item.element, item.where, item.change, item.source].join(' '))
        .join(' '),
  },
  {
    section: 'How-to guides',
    field: 'how_to_guides',
    read: (a) => (a.how_to_guides ?? []).map((item) => `${item.label} ${item.use ?? ''}`).join(' '),
  },
  {
    section: 'How to Test',
    field: 'how_to_test',
    read: (a) => a.how_to_test ?? '',
  },
  {
    section: 'Analysis: Grounding',
    field: 'grounding',
    read: (a) => a.grounding?.reasoning ?? '',
  },
  {
    section: 'Analysis: Root cause',
    field: 'root_cause',
    read: (a) => a.root_cause ?? '',
  },
  {
    section: 'Analysis: Grouping reasoning',
    field: 'grouping_reasoning',
    read: (a) => a.grouping_reasoning ?? '',
  },
  {
    section: 'Analysis: Can the team do this?',
    field: 'can_team_do_it',
    read: (a) => a.can_team_do_it ?? '',
  },
  {
    section: 'Analysis: Doubts',
    field: 'doubts',
    read: (a) => joined(a.doubts),
  },
  {
    section: 'Analysis: Not available',
    field: 'not_available',
    read: (a) => joined(a.not_available),
  },
  {
    section: 'Depends on (reason)',
    field: 'depends_reason',
    read: (a) => a.depends_reason ?? '',
  },
];

// The caps of the template with the longest text of this plan, for the reader to review.
const limitsLines = (ctx: PlanContext): string[] => {
  const { caps } = ctx;
  if (caps === undefined) return [];
  const actions = ctx.file.records;
  const longest = (read: (action: Action) => string): number =>
    Math.max(0, ...actions.map((action) => wordCount(read(action))));
  return [
    '',
    '## Template limits',
    '',
    'Caps of the template for each section, to review against the longest text written in this plan.',
    '',
    ...table(
      ['Section', 'Field', 'Cap (words)', 'Longest in this plan'],
      [
        [
          'Plan',
          'executive_summary (whole plan)',
          String(caps.plan_summary ?? '-'),
          String(wordCount(ctx.summary ?? '')),
        ],
        ...LIMITS.map((limit) => [
          limit.section,
          limit.field,
          String(caps[limit.field] ?? '-'),
          String(longest(limit.read)),
        ]),
        ...(ctx.maxEffortDays === undefined || ctx.maxEffortDays === null
          ? []
          : [
              [
                'Estimate',
                'effort_days',
                `${ctx.maxEffortDays} days`,
                `${Math.max(0, ...actions.map((action) => action.effort_days ?? 0))} days`,
              ],
            ]),
      ],
    ),
  ];
};

export const renderActionsReport = (ctx: PlanContext): string => {
  const numbers = positionOf(ctx);
  const lines = [...headerLines(ctx)];
  for (const [group, all] of groupsOf(ctx)) {
    const shown = listedOf(ctx, all);
    lines.push('', ...groupHeading(ctx, group, all));
    if (shown.length > 0) {
      lines.push(
        '',
        ...table(
          TABLE_HEADER,
          shown.map((action) => {
            const position = numbers.get(action.key) ?? 0;
            return actionRow(ctx, action, position, anchorOf(headingOf(action, position)));
          }),
        ),
      );
    }
    for (const action of shown) {
      lines.push('', ...renderAction(ctx, action, numbers.get(action.key) ?? 0));
    }
    lines.push(...deltaLines(ctx, group, all, 'report'));
  }
  lines.push(...noLongerPendingLines(ctx), ...limitsLines(ctx));
  return `${lines.join('\n')}\n`;
};
