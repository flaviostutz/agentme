// Shared pieces of the renderers of chat.md and actions.md (agentme-edr-policy-020 rule 03). Text
// from the files is data: it is escaped, so it is never read as Markdown or as an instruction.
import nodePath from 'node:path';

import { DEFAULT_DISCLAIMER, DEFAULT_FALLBACK_GROUP } from '../shared/constants';
import { escapeMarkdown } from '../shared/skill-commons';
import type { Action, ActionHint, ActionsFile } from '../shared/skill-commons';
import type { CandidateFinding } from '../shared/types';

import { refId } from './files';
import { countsOf, groupOf, relatedFindings } from './plan-links';
import type { Counts } from './plan-links';
import { URGENCY_ICON } from './standard-rules';

export type PlanView = 'full' | 'delta';

export type PlanContext = {
  file: ActionsFile;
  // Pending findings by `producer:key`; without them the findings are shown as plain keys.
  findings?: ReadonlyMap<string, CandidateFinding>;
  fallbackGroup?: string;
  // Only these groups are shown (positions stay those of the full plan).
  groups?: readonly string[];
  disclaimer?: string;
  // Executive summary of the whole plan.
  summary?: string;
  comparedWith?: string;
  // Actions of the previous plan that have no counterpart any more.
  resolved?: readonly Action[];
  // Absolute folder of the run: the links between chat.md and actions.md are derived from it.
  dir?: string;
  // Repository root: repository-relative links of guides and resources are made relative to the file.
  root?: string;
  view?: PlanView;
  maxActions?: number;
  maxWords?: number;
  sensitiveTypes?: readonly string[];
  // Hints of the findings of the plan by `producer:key`, from action-hints.json when it exists.
  hints?: ReadonlyMap<string, ActionHint>;
  changelogShown?: number;
  // Links to workspace files are relative to the repository root (chat.md is printed in chat, which resolves
  // them from the workspace) instead of relative to the file.
  rootRelativeLinks?: boolean;
};

export const fallbackOf = (ctx: PlanContext): string => ctx.fallbackGroup ?? DEFAULT_FALLBACK_GROUP;
export const disclaimerOf = (ctx: PlanContext): string => ctx.disclaimer ?? DEFAULT_DISCLAIMER;

export const cell = (value: unknown): string =>
  value === undefined || value === null || value === '' ? '-' : escapeMarkdown(String(value));

// Escapes the Markdown of data fields but keeps code spans, so snippets stay readable; a pipe never breaks a table.
export const rich = (value: unknown): string => {
  if (value === undefined || value === null || String(value).trim() === '') return '-';
  return String(value)
    .replaceAll(/\s+/gu, ' ')
    .trim()
    .split(/(`[^`]*`)/u)
    .map((part, index) =>
      index % 2 === 1
        ? part.replaceAll('|', String.raw`\|`)
        : part.replaceAll(/([\\*_[\]<>#|~])/gu, String.raw`\$1`),
    )
    .join('');
};

export const mdLink = (label: string, target: string): string =>
  `[${label}](${/[\s()]/u.test(target) ? `<${target}>` : target})`;

export const word = (count: number, noun: string): string =>
  `${count} ${noun}${count === 1 ? '' : 's'}`;

export const countsText = (counts: Counts): string =>
  `${URGENCY_ICON.now} ${counts.red} · ${URGENCY_ICON.then} ${counts.yellow} · ${URGENCY_ICON.later} ${counts.blue}`;

export const table = (header: string[], rows: string[][]): string[] => [
  `| ${header.join(' | ')} |`,
  `| ${header.map(() => '---').join(' | ')} |`,
  ...rows.map((row) => `| ${row.join(' | ')} |`),
];

export const positionsOf = (file: ActionsFile): Map<string, number> =>
  new Map(file.records.map((action, index) => [action.key, index + 1]));

// The groups with their actions, in the order of the plan.
export const groupsOf = (ctx: PlanContext): [string, Action[]][] => {
  const groups = new Map<string, Action[]>();
  for (const action of ctx.file.records) {
    const name = groupOf(action, fallbackOf(ctx));
    groups.set(name, [...(groups.get(name) ?? []), action]);
  }
  return [...groups.entries()].filter(
    ([name]) => ctx.groups === undefined || ctx.groups.includes(name),
  );
};

export const relatedOf = (ctx: PlanContext, action: Action): CandidateFinding[] =>
  ctx.findings === undefined ? [] : relatedFindings(action, ctx.file.records, ctx.findings);

// Own and related findings of the actions of a group, none counted twice: the counts of the group
// are those of the findings its table rows list.
export const groupCounts = (ctx: PlanContext, actions: readonly Action[]): Counts => {
  const found = new Map(
    actions.flatMap((action) =>
      relatedOf(ctx, action).map((finding) => [refId(finding), finding] as const),
    ),
  );
  return countsOf([...found.values()]);
};

export const urlOf = (url: string): string => url.replaceAll(')', '%29');

// The title of an action of the plan as a link to its heading in actions.md (plain when that heading is not shown).
export const actionLink = (ctx: PlanContext, key: string): string => {
  const index = ctx.file.records.findIndex((action) => action.key === key);
  const action = ctx.file.records[index];
  if (action === undefined) return escapeMarkdown(key);
  const title = escapeMarkdown(action.title);
  const shown = viewOf(ctx) === 'full' || action.change === 'new' || action.change === 'changed';
  return `${markOf(action)}${shown ? mdLink(title, anchorOf(index + 1)) : title}`;
};

// Details of the table: the cap-limited text of the action, or the start of its summary.
export const detailsOf = (action: Action): string => {
  if (action.details !== undefined && action.details !== '') return action.details;
  return (action.executive_summary ?? '').split(/\s+/u).filter(Boolean).slice(0, 40).join(' ');
};

export const needsRefining = (action: Action): boolean =>
  (action.doubts ?? []).includes('not detailed');

// The rating, with ? while it is a draft or not certain (a listed-only action is always a draft).
export const complexityOf = (action: Action): string =>
  action.complexity === undefined
    ? '-'
    : `${action.complexity}${action.complexity_confidence === 'high' ? '' : '?'}`;

// Nd when the estimate is high-confidence, Nd? otherwise.
export const estimateOf = (action: Action): string =>
  action.effort_days === undefined
    ? '-'
    : `${action.effort_days}d${action.effort_confidence === 'high' ? '' : '?'}`;

export const targetOf = (action: Action): string => {
  const { target } = action;
  if (target?.date === undefined) return 'n/a';
  const left = target.days === undefined ? '' : ` (${target.days}d)`;
  const link =
    target.policy_link === undefined ? ' policy' : ` ${mdLink('policy', target.policy_link)}`;
  return `${target.date.slice(0, 10)}${left}${target.source === 'policy' ? link : ''}`;
};

// "New" or "Changed", with "(renamed)" when the title changed; null for unchanged and uncompared actions.
export const changeOf = (action: Action): string | null => {
  if (action.change === undefined || action.change === 'unchanged') return null;
  const renamed = (action.changelog ?? [])[0]?.includes('title changed') ? ' (renamed)' : '';
  return `${action.change.charAt(0).toUpperCase()}${action.change.slice(1)}${renamed}`;
};

// The marker of an action whose findings changed since the previous run (the title data is not changed).
export const UPDATED_MARK = '[UPDATED] ';

export const markOf = (action: Action): string => (action.change === 'changed' ? UPDATED_MARK : '');

// The explicit HTML anchor of the heading of an action in actions.md (agentme-edr-policy-020 rule 08):
// chat.md and the tables of actions.md link to it, so no link depends on the slug that a viewer derives.
export const anchorOf = (position: number): string => `#action-${position}`;

export const headingOf = (action: Action, position: number): string =>
  `${URGENCY_ICON[action.urgency ?? 'later']} ${position} - ${markOf(action)}${escapeMarkdown(action.title)}`;

// The heading line of an action section in actions.md, with its anchor inside the heading.
export const headingLineOf = (action: Action, position: number): string =>
  `### <a id="${anchorOf(position).slice(1)}"></a>${headingOf(action, position)}`;

// A repository-relative link becomes relative to the file that shows it.
export const rebase = (url: string, ctx: PlanContext): string => {
  const { root, dir } = ctx;
  if (root === undefined || dir === undefined) return url;
  if (/^([a-z][a-z0-9+.-]*:|#)/iu.test(url)) return url;
  if (url.startsWith('/') && !url.startsWith(`${root}/`)) return url;
  const target = url.startsWith('/') ? url : nodePath.resolve(root, url);
  return nodePath.relative(dir, target).split(nodePath.sep).join('/');
};

export const viewOf = (ctx: PlanContext): PlanView => ctx.view ?? 'full';

// A path relative to the repository root, with `/` separators (the form of the local links of chat.md).
export const fromRoot = (root: string, path: string): string =>
  nodePath.relative(root, nodePath.resolve(root, path)).split(nodePath.sep).join('/');

// The link target of a source: a URL as written, a workspace path relative to the file (to the repository root in chat.md).
export const hrefOf = (value: string, ctx: PlanContext): string => {
  const text = value.trim();
  if (/^https?:\/\//iu.test(text)) return text;
  return ctx.rootRelativeLinks === true && ctx.root !== undefined
    ? fromRoot(ctx.root, text)
    : rebase(text, ctx);
};

// A text or path that can be shown as a link: a URL or a relative file path.
export const isLinkable = (value: string): boolean =>
  /^(https?:\/\/\S+|[\w./-]+\.\w+(#\S*)?)$/iu.test(value.trim()) && !value.trim().startsWith('/');

// A link whose label is the source itself (the full URL, or the path).
export const sourceLink = (value: string, ctx: PlanContext): string =>
  mdLink(escapeMarkdown(value.trim()), hrefOf(value, ctx));

// A statement (already escaped) with its sources: with one source the statement is the link, with
// several it is followed by a "(link)" for each.
export const withSources = (text: string, links: readonly string[], ctx: PlanContext): string => {
  if (links.length === 0 || text === '-') return text;
  if (links.length === 1) return mdLink(text, hrefOf(links[0], ctx));
  return `${text} (${links.map((link) => mdLink('link', hrefOf(link, ctx))).join(', ')})`;
};

// The links that the action cites for a statement (`description.2`, `how_to_test`, `doubts.1`...).
export const sourcesOn = (action: Action, on: string): string[] =>
  (action.sources ?? []).filter((item) => item.on === on).flatMap((item) => item.links);

// Actions listed in a delta view: only the new and the changed ones.
export const listedOf = (ctx: PlanContext, actions: readonly Action[]): Action[] =>
  viewOf(ctx) === 'delta'
    ? actions.filter((action) => action.change === 'new' || action.change === 'changed')
    : [...actions];

export const filesLine = (dir: string, root: string): string =>
  `Full results: ${['chat.md', 'actions.md', 'actions.json']
    .map((name) => mdLink(name, fromRoot(root, nodePath.join(dir, name))))
    .join(' · ')}`;
