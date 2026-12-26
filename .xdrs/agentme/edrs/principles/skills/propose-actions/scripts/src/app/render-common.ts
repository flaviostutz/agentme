// Shared pieces of the renderers of chat.md and actions.md (agentme-edr-policy-020 rule 03). Text
// from the files is data: it is escaped, so it is never read as Markdown or as an instruction.
import nodePath from 'node:path';

import { DEFAULT_DISCLAIMER, DEFAULT_FALLBACK_GROUP } from '../shared/constants';
import { escapeMarkdown } from '../shared/skill-commons';
import type { Action, ActionHint, ActionsFile } from '../shared/skill-commons';
import type { CandidateFinding } from '../shared/types';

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
  // Absolute folder of the run: the links between chat.md and actions.md need it.
  dir?: string;
  // Repository root: repository-relative links of guides and resources are made relative to the file.
  root?: string;
  view?: PlanView;
  maxActions?: number;
  maxWords?: number;
  caps?: Readonly<Record<string, number>>;
  maxEffortDays?: number | null;
  sensitiveTypes?: readonly string[];
  // Hints of the findings of the plan by `producer:key`, from action-hints.json when it exists.
  hints?: ReadonlyMap<string, ActionHint>;
  changelogShown?: number;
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

// Own findings of the actions of a group: the counts of a group never count a finding twice.
export const groupCounts = (ctx: PlanContext, actions: readonly Action[]): Counts => {
  const own = actions.flatMap((action) =>
    action.findings.flatMap((ref) => {
      const found = ctx.findings?.get(`${ref.producer}:${ref.key}`);
      return found === undefined ? [] : [found];
    }),
  );
  return countsOf(own);
};

export const urlOf = (url: string): string => url.replaceAll(')', '%29');

// Details of the table: the cap-limited text of the action, or the start of its summary.
export const detailsOf = (action: Action): string => {
  if (action.details !== undefined && action.details !== '') return action.details;
  return (action.executive_summary ?? '').split(/\s+/u).filter(Boolean).slice(0, 40).join(' ');
};

export const needsRefining = (action: Action): boolean =>
  (action.doubts ?? []).includes('not detailed');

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

export const headingOf = (action: Action, position: number): string =>
  `${URGENCY_ICON[action.urgency ?? 'later']} ${position} - ${escapeMarkdown(action.title)}`;

// The anchor that editors and GitHub give to a heading: lower case, symbols and emoji dropped, spaces as hyphens.
export const anchorOf = (heading: string): string =>
  `#${heading
    .toLowerCase()
    .replaceAll(/[^\p{L}\p{N}\p{M}_ -]/gu, '')
    .replaceAll(' ', '-')}`;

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

// Actions listed in a delta view: only the new and the changed ones.
export const listedOf = (ctx: PlanContext, actions: readonly Action[]): Action[] =>
  viewOf(ctx) === 'delta'
    ? actions.filter((action) => action.change === 'new' || action.change === 'changed')
    : [...actions];

export const filesLine = (dir: string): string =>
  `Full results: ${['chat.md', 'actions.md', 'actions.json']
    .map((name) => mdLink(name, nodePath.join(dir, name)))
    .join(' · ')}`;
