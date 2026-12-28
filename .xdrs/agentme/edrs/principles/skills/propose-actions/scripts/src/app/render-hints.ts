// The Hints column of the Related Findings of an action in actions.md: only the tips, links and
// files of a finding (its facts are already in the columns). Hint text is plain data from a
// provider: it is escaped and never interpreted (agentme-edr-021 rule 14).
import nodePath from 'node:path';

import { escapeMarkdown } from '../shared/skill-commons';
import type { ActionHint } from '../shared/skill-commons';
import type { CandidateFinding } from '../shared/types';

import { hintOf } from './hints';
import { mdLink, urlOf } from './render-common';
import type { PlanContext } from './render-common';

// Files are relative to the run folder (or absolute); the link is relative to actions.md.
const fileLink = (path: string, ctx: PlanContext): string => {
  const target =
    ctx.dir === undefined
      ? path
      : nodePath.relative(ctx.dir, nodePath.resolve(ctx.dir, path)).split(nodePath.sep).join('/');
  return `File: ${mdLink(escapeMarkdown(target), target)}`;
};

// The text of the cell of a finding: its tips, links and files, or why they failed; empty otherwise.
const hintLines = (hint: ActionHint | undefined, ctx: PlanContext): string[] => {
  if (hint === undefined) return [];
  if (hint.status === 'failed')
    return [`Failed: ${escapeMarkdown(hint.reason ?? 'no reason given')}`];
  if (hint.status !== 'fetched') return [];
  return [
    ...(hint.tips ?? []).map((text) => `Tip: ${escapeMarkdown(text)}`),
    ...(hint.links ?? []).map((url) => `Link: ${mdLink(escapeMarkdown(url), urlOf(url))}`),
    ...(hint.files ?? []).map((path) => fileLink(path, ctx)),
  ];
};

// One entry per finding of the action; the column is shown only when some finding has something to say.
export const hintCells = (
  ctx: PlanContext,
  findings: readonly CandidateFinding[],
): string[] | null => {
  const { hints } = ctx;
  if (hints === undefined || hints.size === 0) return null;
  const sensitive = ctx.sensitiveTypes ?? [];
  const cells = findings.map((finding) =>
    hintLines(hintOf(hints, finding, sensitive), ctx).join('<br>'),
  );
  return cells.every((text) => text === '')
    ? null
    : cells.map((text) => (text === '' ? '-' : text));
};
