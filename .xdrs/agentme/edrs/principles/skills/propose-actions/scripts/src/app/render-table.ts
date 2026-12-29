// The parts that chat.md and actions.md share: header, summary table and the table of each group.
import { CHAT_FINDINGS_SHOWN, PLACEHOLDER_FINDINGS_SHOWN } from '../shared/constants';
import { escapeMarkdown } from '../shared/skill-commons';
import type { Action } from '../shared/skill-commons';

import {
  cell,
  changeOf,
  markOf,
  complexityOf,
  countsText,
  detailsOf,
  disclaimerOf,
  estimateOf,
  fallbackOf,
  groupCounts,
  groupsOf,
  mdLink,
  needsRefining,
  positionsOf,
  rich,
  relatedOf,
  table,
  targetOf,
  urlOf,
  viewOf,
  word,
} from './render-common';
import type { PlanContext } from './render-common';
import { warningOf } from './render-context';
import { groupOf } from './plan-links';
import { URGENCY_ICON } from './standard-rules';

const urgencyOf = (action: Action): string => URGENCY_ICON[action.urgency ?? 'later'];

// The order of the work across teams: every wave can start when the previous ones are done. The records
// come after the actions they depend on, so one pass gives each action its wave.
const executionOrder = (ctx: PlanContext): string[] => {
  const waves = ctx.file.records.reduce<Map<string, number>>(
    (found, action) =>
      new Map(found).set(
        action.key,
        Math.max(-1, ...(action.depends_on ?? []).map((key) => found.get(key) ?? -1)) + 1,
      ),
    new Map(),
  );
  const last = Math.max(0, ...waves.values());
  if (last === 0) return [];
  const steps = Array.from({ length: last + 1 }, (_, wave) =>
    ctx.file.records.flatMap((action, index) =>
      waves.get(action.key) === wave ? [`#${index + 1}`] : [],
    ),
  );
  return [
    '',
    `**Execution order:** ${steps.map((numbers, wave) => `${wave + 1}) ${numbers.join(', ')}`).join(' · ')}. Actions of the same step can run in parallel.`,
  ];
};

export const headerLines = (ctx: PlanContext): string[] => {
  const { file } = ctx;
  const producers = [...new Set((file.scope.producers as string[] | undefined) ?? [])];
  const from = producers.length === 0 ? '' : ` from the findings of ${producers.join(', ')}`;
  const lines = [
    '# Plan of actions',
    '',
    `Generated ${escapeMarkdown(file.generated_at)}${from}.`,
    ctx.comparedWith === undefined
      ? 'No previous plan to compare with.'
      : `Compared with: ${escapeMarkdown(ctx.comparedWith)}.${viewOf(ctx) === 'delta' ? ' Only new and changed actions are shown.' : ''}`,
    '',
    `> ${escapeMarkdown(disclaimerOf(ctx))}`,
    ...(file.warnings.length === 0
      ? []
      : ['', ...file.warnings.map((warning) => `> Warning: ${escapeMarkdown(warning)}`)]),
    ...(ctx.summary === undefined || ctx.summary === ''
      ? []
      : ['', '## Executive summary', '', rich(ctx.summary)]),
    ...executionOrder(ctx),
  ];
  return [...lines, '', '## Summary', '', ...summaryTable(ctx)];
};

const summaryTable = (ctx: PlanContext): string[] =>
  table(
    ['Group', 'Actions', 'now', 'then', 'later', '🔴', '🟡', '🔵'],
    groupsOf(ctx).map(([name, actions]) => {
      const counts = groupCounts(ctx, actions);
      const of = (urgency: string): number =>
        actions.filter((action) => (action.urgency ?? 'later') === urgency).length;
      return [
        cell(name),
        String(actions.length),
        String(of('now')),
        String(of('then')),
        String(of('later')),
        String(counts.red),
        String(counts.yellow),
        String(counts.blue),
      ];
    }),
  );

export const groupHeading = (
  ctx: PlanContext,
  name: string,
  actions: readonly Action[],
): string[] => [
  `## ${cell(name)}${actions.some((action) => action.team_status === 'proposed') ? ' (proposed team)' : ''}`,
  '',
  `${word(actions.length, 'action')} · ${countsText(groupCounts(ctx, actions))}`,
];

// The related findings as links `🔴1🟡2` (the number is the position in the list), at most 5 (2 for
// an action that needs refining), then `+N`.
const findingLabels = (ctx: PlanContext, action: Action): string => {
  if (ctx.findings === undefined) {
    const shown = action.findings.slice(0, 3).map((ref) => escapeMarkdown(ref.key));
    const more = action.findings.length - shown.length;
    return shown.length === 0 ? '-' : `${shown.join(', ')}${more > 0 ? ` +${more}` : ''}`;
  }
  const related = relatedOf(ctx, action);
  const limit = needsRefining(action) ? PLACEHOLDER_FINDINGS_SHOWN : CHAT_FINDINGS_SHOWN;
  const labels = related.slice(0, limit).map((finding, index) => {
    const label = `${URGENCY_ICON[finding.urgency]}${index + 1}`;
    return finding.url === undefined ? label : `[${label}](${urlOf(finding.url)})`;
  });
  const more = related.length - labels.length;
  return `${labels.join('')}${more > 0 ? ` +${more}` : ''}` || '-';
};

export const TABLE_HEADER = [
  '#',
  'Status',
  'Action',
  'Details',
  'Est.',
  'Complexity',
  'Target date',
  'Findings',
];

// "Waits for #4, #11": what has to be done before this action can finish, by the number of the tables.
const waitsFor = (ctx: PlanContext, action: Action): string | null => {
  const numbers = positionsOf(ctx.file);
  const waiting = (action.depends_on ?? []).flatMap((key) => {
    const position = numbers.get(key);
    return position === undefined ? [] : [`#${position}`];
  });
  return waiting.length === 0 ? null : `Waits for ${waiting.join(', ')}`;
};

// A row of the table of a group; `link` is null for an action that is not detailed yet.
export const actionRow = (
  ctx: PlanContext,
  action: Action,
  position: number,
  link: string | null,
): string[] => {
  const change = viewOf(ctx) === 'delta' ? changeOf(action) : null;
  const title = escapeMarkdown(action.title);
  const mark = `${needsRefining(action) ? '[NEEDS REFINING] ' : ''}${markOf(action)}`;
  const notes = [waitsFor(ctx, action), warningOf(action, ctx)].filter(
    (note): note is string => note !== null,
  );
  return [
    String(position),
    urgencyOf(action),
    `**${mark}${link === null ? title : mdLink(title, link)}**${change === null ? '' : `<br>_${change}_`}`,
    rich(detailsOf(action)) + notes.map((note) => `<br>_${note}_`).join(''),
    estimateOf(action),
    complexityOf(action),
    targetOf(action),
    findingLabels(ctx, action),
  ];
};

export const positionOf = (ctx: PlanContext): Map<string, number> => positionsOf(ctx.file);

// In the delta view: the unchanged titles and the actions that are not pending any more, per group.
const goneLines = (
  gone: readonly Action[],
  heading: string,
  style: 'chat' | 'report',
): string[] => {
  if (style === 'chat')
    return gone.flatMap((item) => ['', `${heading}: ${escapeMarkdown(item.title)}`]);
  if (gone.length === 0) return [];
  return [
    '',
    `**${heading}:**`,
    '',
    ...gone.map(
      (item) => `- ${escapeMarkdown(item.title)} (${word(item.findings.length, 'finding')})`,
    ),
  ];
};

export const deltaLines = (
  ctx: PlanContext,
  group: string,
  actions: readonly Action[],
  style: 'chat' | 'report',
): string[] => {
  if (viewOf(ctx) !== 'delta') return [];
  const unchanged = actions.filter((action) => action.change === 'unchanged');
  const gone = (ctx.resolved ?? []).filter((item) => groupOf(item, fallbackOf(ctx)) === group);
  const heading = 'No longer pending (closed, deferred or reassigned; not necessarily fixed)';
  return [
    ...(unchanged.length === 0
      ? []
      : ['', `Unchanged: ${unchanged.map((action) => escapeMarkdown(action.title)).join('; ')}`]),
    ...goneLines(gone, heading, style),
  ];
};

// The full plan ends with the actions that are not pending any more.
export const noLongerPendingLines = (ctx: PlanContext): string[] =>
  viewOf(ctx) === 'full' && (ctx.resolved ?? []).length > 0
    ? [
        '',
        '## No longer pending',
        '',
        'Closed, deferred or reassigned; not necessarily fixed.',
        '',
        ...(ctx.resolved ?? []).map(
          (item) =>
            `- ${cell(groupOf(item, fallbackOf(ctx)))} · ${escapeMarkdown(item.title)} (${word(item.findings.length, 'finding')})`,
        ),
      ]
    : [];
