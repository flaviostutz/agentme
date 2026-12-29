// chat.md: the screen. A table per group with the first actions of the plan, the links to the full
// results at the top and at the end, and a count of the actions that are not shown.
import nodePath from 'node:path';

import { CHAT_MAX_ROWS, CHAT_MAX_WORDS, wordCount } from '../shared/skill-commons';
import type { Action } from '../shared/skill-commons';

import { cell, filesLine, fromRoot, groupsOf, listedOf, table, word } from './render-common';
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
import { renderActionsReport } from './render-report';
import { URGENCY_ICON } from './standard-rules';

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

// The line of the heading of each action in actions.md. Editors open `<file>:<line>` but do not resolve
// heading anchors, so chat.md links to the line (agentme-edr-policy-020 rule 08).
const headingLines = (report: string): Map<number, number> => {
  const lines = new Map<number, number>();
  for (const [index, line] of report.split('\n').entries()) {
    const found = /^### <a id="action-(\d+)"><\/a>/.exec(line);
    if (found?.[1] !== undefined) lines.set(Number(found[1]), index + 1);
  }
  return lines;
};

// The title of every listed action links to the heading of its section in actions.md, also an action
// that still needs refining, because actions.md has a section for it.
const chatOnce = (ctx: PlanContext, maxActions: number, lineOf: Map<number, number>): string => {
  const root = ctx.root ?? '.';
  const dir = ctx.dir ?? root;
  const actionsPath = fromRoot(root, nodePath.join(dir, 'actions.md'));
  const numbers = positionOf(ctx);
  const files = filesLine(dir, root);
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
            const position = numbers.get(action.key) ?? 0;
            const line = lineOf.get(position);
            return actionRow(
              ctx,
              action,
              position,
              line === undefined ? null : `${actionsPath}:${line}`,
            );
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
export const renderActionsChat = (plan: PlanContext): string => {
  const ctx: PlanContext = { ...plan, rootRelativeLinks: true };
  const maxWords = ctx.maxWords ?? CHAT_MAX_WORDS;
  const lineOf = headingLines(renderActionsReport(plan));
  const fit = (rows: number): string => {
    const text = chatOnce(ctx, rows, lineOf);
    return wordCount(text) <= maxWords || rows <= 1 ? text : fit(Math.floor(rows * 0.8));
  };
  return fit(ctx.maxActions ?? CHAT_MAX_ROWS);
};
