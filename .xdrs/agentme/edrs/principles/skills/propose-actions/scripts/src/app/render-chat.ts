// chat.md: the screen. A table per group with the first actions of the plan, the links to the full
// results at the top and at the end, and a count of the actions that are not shown.
import nodePath from 'node:path';

import { CHAT_MAX_ROWS, CHAT_MAX_WORDS, wordCount } from '../shared/skill-commons';
import type { Action } from '../shared/skill-commons';

import {
  cell,
  filesLine,
  groupsOf,
  headingOf,
  listedOf,
  needsRefining,
  table,
  word,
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
import { URGENCY_ICON } from './standard-rules';

// The line of each action heading in actions.md; line links open the file there in editors and chats.
const headingLines = (ctx: PlanContext, actionsMd: string): Map<string, number> => {
  const lines = actionsMd.split('\n');
  const numbers = positionOf(ctx);
  const found = new Map<string, number>();
  let from = 0;
  for (const action of ctx.file.records) {
    const index = lines.indexOf(`### ${headingOf(action, numbers.get(action.key) ?? 0)}`, from);
    if (index === -1) continue;
    found.set(action.key, index + 1);
    from = index + 1;
  }
  return found;
};

const colourCounts = (actions: readonly Action[]): string =>
  (['now', 'then', 'later'] as const)
    .map((urgency) => ({
      urgency,
      count: actions.filter((action) => (action.urgency ?? 'later') === urgency).length,
    }))
    .filter((item) => item.count > 0)
    .map((item) => `${URGENCY_ICON[item.urgency]} ${item.count}`)
    .join(' · ');

const notShownLines = (hidden: { group: string; actions: Action[] }[], max: number): string[] => {
  const all = hidden.flatMap((item) => item.actions);
  return [
    '',
    `## Not shown (chat.md lists the first ${max} actions)`,
    '',
    `${word(all.length, 'more action')} · ${colourCounts(all)}`,
    '',
    ...hidden.map(
      (item) =>
        `- ${cell(item.group)}: ${word(item.actions.length, 'action')} · ${colourCounts(item.actions)}`,
    ),
    '',
    'All of them are in `actions.md` and `actions.json`.',
  ];
};

// Without the heading line the link opens the file at the top.
const linkOf = (path: string, line: number | undefined): string =>
  line === undefined ? path : `${path}#L${line}`;

const chatOnce = (ctx: PlanContext, actionsMd: string, maxActions: number): string => {
  const dir = ctx.dir ?? '.';
  const actionsPath = nodePath.join(dir, 'actions.md');
  const headings = headingLines(ctx, actionsMd);
  const numbers = positionOf(ctx);
  const files = filesLine(dir);
  const lines = [files, '', ...headerLines(ctx)];
  let budget = maxActions;
  const hidden: { group: string; actions: Action[] }[] = [];
  for (const [group, all] of groupsOf(ctx)) {
    const listed = listedOf(ctx, all);
    const shown = listed.slice(0, budget);
    budget -= shown.length;
    if (listed.length > shown.length) hidden.push({ group, actions: listed.slice(shown.length) });
    lines.push('', ...groupHeading(ctx, group, all));
    if (shown.length > 0) {
      lines.push(
        '',
        ...table(
          TABLE_HEADER,
          shown.map((action) => {
            const line = headings.get(action.key);
            const link = needsRefining(action) ? null : linkOf(actionsPath, line);
            return actionRow(ctx, action, numbers.get(action.key) ?? 0, link);
          }),
        ),
      );
    }
    lines.push(...deltaLines(ctx, group, all, 'chat'));
  }
  lines.push(...noLongerPendingLines(ctx));
  if (hidden.length > 0) lines.push(...notShownLines(hidden, maxActions));
  lines.push('', files);
  return `${lines.join('\n')}\n`;
};

// chat.md of a plan: the first `maxActions` actions, fewer when the word cap of the screen would
// be exceeded (agentme-edr-policy-020 rule 04); the rest is counted in the "Not shown" section.
export const renderActionsChat = (plan: PlanContext, actionsMd: string): string => {
  const ctx: PlanContext = { ...plan, absoluteLinks: true };
  const maxWords = ctx.maxWords ?? CHAT_MAX_WORDS;
  const fit = (rows: number): string => {
    const text = chatOnce(ctx, actionsMd, rows);
    return wordCount(text) <= maxWords || rows <= 1 ? text : fit(Math.floor(rows * 0.8));
  };
  return fit(ctx.maxActions ?? CHAT_MAX_ROWS);
};
