// actions.md: the full detail of the plan, uncapped, with the same group tables as chat.md.
import { CHANGELOG_SHOWN, NOT_DETAILED } from '../shared/constants';
import { escapeMarkdown, redactRecord } from '../shared/skill-commons';
import type { Action } from '../shared/skill-commons';
import type { CandidateFinding } from '../shared/types';

import { hintsSection } from './render-hints';
import { blockersSection, contextSection, requestSection } from './render-context';
import {
  actionLink,
  anchorOf,
  cell,
  changeOf,
  groupsOf,
  headingOf,
  complexityOf,
  estimateOf,
  isLinkable,
  listedOf,
  mdLink,
  needsRefining,
  rebase,
  relatedOf,
  rich,
  sourceLink,
  sourcesOn,
  table,
  urlOf,
  withSources,
} from './render-common';
import type { PlanContext } from './render-common';
import { parseSteps } from './steps';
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

// One numbered step per line, linked to its sources; a fenced snippet keeps its lines under its step.
export const stepsOf = (action: Action, ctx: PlanContext): string[] =>
  parseSteps(action.description).flatMap((step, index, all) => {
    // Sources cite the steps with text by position, so a snippet-only step is not counted.
    const position = all.slice(0, index + 1).filter((item) => item.text !== '').length;
    const links = step.text === '' ? [] : sourcesOn(action, `description.${position}`);
    const text =
      step.text === '' ? [] : [`${step.number} ${withSources(rich(step.text), links, ctx)}`.trim()];
    return [...text, ...step.snippet];
  });

const linkLine = (label: string, url: string, use: string | undefined, ctx: PlanContext): string =>
  `- ${mdLink(escapeMarkdown(label), rebase(url, ctx))}${use === undefined || use === '' ? '' : `: ${rich(use)}`}`;

const URL_LIKE = /^(https?:\/\/\S+|[\w./-]+\.\w+(#\S*)?)$/u;

const resourceLine = (value: string, ctx: PlanContext): string =>
  URL_LIKE.test(value) ? linkLine(value, value, undefined, ctx) : `- ${rich(value)}`;

const titleOf = (ctx: PlanContext, key: string): string => actionLink(ctx, key);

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

// A fix of another team has no findings of its own: they are closed together with the monitor that asks for it.
const monitorsOf = (ctx: PlanContext, action: Action): Action[] =>
  ctx.file.records.filter(
    (other) => other.kind === 'monitor' && (other.depends_on ?? []).includes(action.key),
  );

const relatedTable = (ctx: PlanContext, action: Action): string[] => {
  const related = relatedOf(ctx, action);
  if (related.length === 0) return ['_No findings in this report._'];
  const monitors = monitorsOf(ctx, action);
  if (action.findings.length === 0 && monitors.length > 0) {
    const links = related.map((finding) =>
      finding.url === undefined
        ? cell(finding.key)
        : `[${cell(finding.key)}](${urlOf(finding.url)})`,
    );
    return [
      `Closed together with ${monitors.map((monitor) => titleOf(ctx, monitor.key)).join('; ')}, which lists them in full: ${links.join(', ')}.`,
    ];
  }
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
      item.source !== undefined && isLinkable(item.source)
        ? sourceLink(item.source, ctx)
        : rich(item.source),
    ]),
  );

// The monitors that ask the team of this action for it: how to ask is in their "Request to team".
const askingOf = (ctx: PlanContext, action: Action): string[] =>
  monitorsOf(ctx, action)
    .filter((monitor) =>
      (monitor.team_request ?? []).some(
        (request) =>
          request.team.trim().toLowerCase() === (action.support_group ?? '').toLowerCase(),
      ),
    )
    .map((monitor) => monitor.key);

// Who asked for the action and what it unblocks; a monitor that asks the team is named once.
const askedBullets = (ctx: PlanContext, action: Action): string[] => {
  const titles = (keys: readonly string[]): string =>
    keys.map((key) => titleOf(ctx, key)).join('; ');
  const asking = askingOf(ctx, action);
  const unblocks = (action.unblocks ?? []).filter((key) => !asking.includes(key));
  const raised = action.raised_from;
  const raisedBy = raised !== undefined && asking.includes(raised);
  return [
    ...(asking.length === 0
      ? []
      : [
          `- **Requested by:** ${titles(asking)} (see its "Request to team" for what is asked and through which channel)${raisedBy ? ', and its urgency raised this action' : ''}.`,
        ]),
    ...(unblocks.length === 0 ? [] : [`- **Unblocks:** ${titles(unblocks)}`]),
    ...(raised === undefined || raisedBy
      ? []
      : [`- **Status raised** because ${titleOf(ctx, raised)} depends on this action.`]),
  ];
};

const bullets = (ctx: PlanContext, action: Action): string[] => {
  const change = changeOf(action);
  const titles = (keys: readonly string[]): string =>
    keys.map((key) => titleOf(ctx, key)).join('; ');
  return [
    // The target date and the findings are in the table row of the action.
    ...(action.effort_assumptions === undefined || needsRefining(action)
      ? []
      : [`- **Estimate:** ${estimateOf(action)} — ${rich(action.effort_assumptions)}`]),
    ...(action.complexity_reasoning === undefined || needsRefining(action)
      ? []
      : [`- **Complexity:** ${complexityOf(action)} — ${rich(action.complexity_reasoning)}`]),
    ...((action.depends_on ?? []).length === 0
      ? []
      : [
          `- **Depends on:** ${titles(action.depends_on ?? [])}: ${withSources(rich(action.depends_reason), sourcesOn(action, 'depends_reason'), ctx)}`,
        ]),
    ...askedBullets(ctx, action),
    ...((action.related ?? []).length === 0
      ? []
      : [`- **Related actions:** ${titles(action.related ?? [])}`]),
    ...(change === null ? [] : [`- **Change since the previous run:** ${change}`]),
  ];
};

// Statements of the analysis shown on one line, with their label.
const LABELED = [
  ['root_cause', '**Root cause:**'],
  ['grouping_reasoning', '**Grouping reasoning:**'],
  ['can_team_do_it', '**Can the team do this?**'],
] as const;

const blank = (value: string | undefined): boolean => (value ?? '').trim() === '';

// Only the fields with text are shown, so an action never lists "none" or "-" lines; each statement links to its sources.
const analysis = (action: Action, ctx: PlanContext): string[] => {
  const level = action.grounding?.level;
  const doubts = (action.doubts ?? []).filter((item) => item !== NOT_DETAILED);
  const notAvailable = action.not_available ?? [];
  const resources = action.resources ?? [];
  const statement = (text: string | undefined, on: string): string =>
    withSources(rich(text), sourcesOn(action, on), ctx);
  const bulletsOf = (all: readonly string[], name: string): string[] =>
    all.flatMap((item, index) =>
      item === NOT_DETAILED ? [] : [`- ${statement(item, `${name}.${index + 1}`)}`],
    );
  const blocks = [
    level === undefined
      ? []
      : [
          `**Grounding:** ${GROUNDING_LABEL[level]}. ${blank(action.grounding?.reasoning) ? '' : statement(action.grounding?.reasoning, 'grounding')}`.trim(),
        ],
    resources.length === 0
      ? []
      : ['**Resources**', '', ...resources.map((value) => resourceLine(value, ctx))],
    ...LABELED.flatMap(([name, label]) =>
      blank(action[name]) ? [] : [[`${label} ${statement(action[name], name)}`]],
    ),
    doubts.length === 0 ? [] : ['**Doubts**', '', ...bulletsOf(action.doubts ?? [], 'doubts')],
    notAvailable.length === 0
      ? []
      : ['**Not available**', '', ...bulletsOf(notAvailable, 'not_available')],
  ].filter((block) => block.length > 0);
  return blocks.length === 0
    ? []
    : [
        '#### Analysis',
        '',
        ...blocks.flatMap((block, index) => (index === 0 ? block : ['', ...block])),
      ];
};

const blockOf = (heading: string, lines: string[]): string[] =>
  lines.length === 0 ? [] : [`**${heading}**`, '', ...lines];

// First thing under the heading of an action that was only listed, so nobody acts on it as if it were analysed.
const NOT_REFINED_NOTICE =
  '> **NOT REFINED YET:** misses information and in-depth analysis. Refine it before doing the work.';

export const renderAction = (ctx: PlanContext, source: Action, position: number): string[] => {
  const action = redactRecord(ctx.file, source).attributes as Action;
  const section = hintsSection(ctx, action);
  const guides = action.how_to_guides ?? [];
  const blocks = [
    needsRefining(action) ? [NOT_REFINED_NOTICE] : [],
    !needsRefining(action) && !blank(action.executive_summary)
      ? [`**Executive summary:** ${rich(action.executive_summary)}`]
      : [],
    bullets(ctx, action),
    blockOf('Description', stepsOf(action, ctx)),
    blockOf(
      'Affected Elements',
      (action.affected_elements ?? []).length === 0 ? [] : elementsTable(ctx, action),
    ),
    blockOf(
      'How-to guides',
      guides.map((guide) => linkLine(guide.label, guide.url, guide.use, ctx)),
    ),
    blockOf(
      'How to Test',
      blank(action.how_to_test)
        ? []
        : [withSources(rich(action.how_to_test), sourcesOn(action, 'how_to_test'), ctx)],
    ),
    requestSection(action, ctx),
    contextSection(action, ctx),
    needsRefining(action) ? [] : analysis(action, ctx),
    section,
    ['#### Related Findings (closed when this action is done)', '', ...relatedTable(ctx, action)],
    (action.changelog ?? []).length === 0
      ? []
      : [
          '**Changelog**',
          '',
          ...(action.changelog ?? [])
            .slice(0, ctx.changelogShown ?? CHANGELOG_SHOWN)
            .map((entry) => `- ${rich(entry)}`),
        ],
  ].filter((block) => block.length > 0);
  return [`### ${headingOf(action, position)}`, ...blocks.flatMap((block) => ['', ...block])];
};

export const renderActionsReport = (ctx: PlanContext): string => {
  const numbers = positionOf(ctx);
  const lines = [...headerLines(ctx), ...blockersSection(ctx, numbers)];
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
  lines.push(...noLongerPendingLines(ctx));
  return `${lines.join('\n')}\n`;
};
