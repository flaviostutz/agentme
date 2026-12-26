// The "Prepared data and tips" section of an action in actions.md. Hint text is plain data from
// a provider: it is escaped and never interpreted (agentme-edr-021 rule 14).
import nodePath from 'node:path';

import { escapeMarkdown } from '../shared/skill-commons';
import type { ActionHint, Action } from '../shared/skill-commons';
import type { CandidateFinding } from '../shared/types';

import { hintOf } from './hints';
import { mdLink, relatedOf, urlOf } from './render-common';
import type { PlanContext } from './render-common';

const labelOf = (finding: CandidateFinding): string => {
  const label = escapeMarkdown(String(finding.number ?? finding.key));
  return finding.url === undefined ? label : `[${label}](${urlOf(finding.url)})`;
};

// Files are relative to the run folder (or absolute); the link is relative to actions.md.
const fileLink = (path: string, ctx: PlanContext): string => {
  const target =
    ctx.dir === undefined
      ? path
      : nodePath.relative(ctx.dir, nodePath.resolve(ctx.dir, path)).split(nodePath.sep).join('/');
  return `- File: ${mdLink(escapeMarkdown(target), target)}`;
};

const findingLines = (
  finding: CandidateFinding,
  hint: ActionHint | undefined,
  ctx: PlanContext,
): string[] => {
  const head = `- ${labelOf(finding)}: `;
  if (hint === undefined) return [`${head}no hints for this finding`];
  if (hint.status === 'pending') return [`${head}pending, not fetched yet; refine fetches it`];
  if (hint.status !== 'fetched') {
    return [`${head}${hint.status}, ${escapeMarkdown(hint.reason ?? 'no reason given')}`];
  }
  return [
    `${head}fetched`,
    ...(hint.facts ?? []).map((text) => `  - Fact: ${escapeMarkdown(text)}`),
    ...(hint.tips ?? []).map((text) => `  - Tip: ${escapeMarkdown(text)}`),
    ...(hint.links ?? []).map((url) => `  - Link: ${mdLink(escapeMarkdown(url), urlOf(url))}`),
    ...(hint.files ?? []).map((path) => `  ${fileLink(path, ctx)}`),
  ];
};

// Empty without a hints file or when no finding of the action has a hint.
export const hintsSection = (ctx: PlanContext, action: Action): string[] => {
  const { hints } = ctx;
  if (hints === undefined || hints.size === 0) return [];
  const related = relatedOf(ctx, action);
  const sensitive = ctx.sensitiveTypes ?? [];
  const entries = related.map((finding) => ({ finding, hint: hintOf(hints, finding, sensitive) }));
  if (entries.every((entry) => entry.hint === undefined)) return [];
  return [
    '#### Prepared data and tips',
    '',
    ...entries.flatMap(({ finding, hint }) => findingLines(finding, hint, ctx)),
  ];
};
