// `resync`: when published.json is lost, matches the actions that would be created to the work
// items listed by work-items-list. A work item with the action key and the generator as tags is a
// match (with a `marker_tag` in the plan: the marker as tag and the action key in the description
// footer); a title-only match is a proposal that needs a per-item yes (--accept <key>=<id>).
import nodePath from 'node:path';

import { DEFAULT_SINCE_DAYS, SKILL_NAME } from '../shared/constants';
import { usageError } from '../shared/errors';
import { buildStandardFile } from '../shared/skill-commons';
import type { Published } from '../shared/skill-commons';

import { parseArgs } from './args';
import { parsePlan } from './record';
import type { PlanFile, PlanItem } from './plan';
import type { Deps } from './ports';
import { cell, itemCell, renderScreen } from './render';

export const RESYNC_USAGE =
  'resync.ts --plan <plan.json> --work-items <work-items-list.json> [--work-items <more.json>] --out-dir <run-folder> [--accept <key>=<id>,...] [--generated-at <ISO date>]';

export type ListedWorkItem = {
  id: number;
  rev: number;
  title: string;
  tags: string[];
  url: string;
  // HTML of the description, where the footer names the action key.
  description?: string;
};

export type WorkItemsList = {
  project?: string;
  sinceDays?: number;
  count?: number;
  truncated?: boolean;
  workItems: ListedWorkItem[];
};

export type Candidate = { key: string; title: string; backlogUrl: string };

export type Match = {
  key: string;
  title: string;
  backlogUrl: string;
  item: ListedWorkItem;
  how: 'tag' | 'accepted';
};

export type Proposal = {
  key: string;
  title: string;
  reason: 'title only' | 'several tagged';
  candidates: ListedWorkItem[];
};

export const parseWorkItemsList = (text: string, file: string): WorkItemsList => {
  const parsed = ((): unknown => {
    try {
      return JSON.parse(text);
    } catch (error) {
      throw usageError(`${file}: not valid JSON: ${(error as Error).message}`);
    }
  })() as Partial<WorkItemsList> | null;
  const valid =
    Array.isArray(parsed?.workItems) &&
    parsed.workItems.every(
      (item) =>
        Number.isInteger(item.id) &&
        Number.isInteger(item.rev) &&
        typeof item.title === 'string' &&
        typeof item.url === 'string' &&
        Array.isArray(item.tags),
    );
  if (!valid) throw usageError(`${file}: expected the JSON printed by work-items-list`);
  return parsed as WorkItemsList;
};

const comparable = (text: string): string => {
  try {
    return decodeURIComponent(text).toLowerCase();
  } catch {
    return text.toLowerCase();
  }
};

const inBacklog = (item: ListedWorkItem, backlogUrl: string): boolean =>
  comparable(item.url).startsWith(`${comparable(backlogUrl)}/`);

const hasTag = (item: ListedWorkItem, tag: string): boolean =>
  item.tags.some((candidate) => comparable(candidate.trim()) === comparable(tag));

const textOf = (html: string): string =>
  `${html
    .replaceAll(/<[^>]+>/g, ' ')
    .replaceAll('\\', '')
    .replaceAll(/\s+/g, ' ')
    .toLowerCase()} `;

// Carries the marker tag and its footer names this action key.
const isMarkedFor = (item: ListedWorkItem, key: string, markerTag: string): boolean =>
  hasTag(item, markerTag) &&
  textOf(item.description ?? '').includes(`action key: ${key.toLowerCase()} `);

export const candidatesOf = (plan: PlanFile): Candidate[] =>
  plan.items.flatMap((item: PlanItem) =>
    item.operation === 'create' && item.backlog_url !== undefined
      ? [{ key: item.key, title: item.title, backlogUrl: item.backlog_url }]
      : [],
  );

export const parseAccepted = (pairs: string[]): Map<string, number> =>
  new Map(
    pairs.map((pair) => {
      const [key, id] = pair.split('=');
      if (!key || !Number.isInteger(Number(id))) {
        throw usageError(
          `--accept expects <action key>=<work item id>, got ${JSON.stringify(pair)}`,
        );
      }
      return [key, Number(id)];
    }),
  );

export type ResyncResult = {
  matches: Match[];
  proposals: Proposal[];
  notFound: Candidate[];
};

export const matchCandidates = (
  plan: PlanFile,
  workItems: readonly ListedWorkItem[],
  accepted: ReadonlyMap<string, number>,
): ResyncResult => {
  const candidates = candidatesOf(plan);
  const unknown = [...accepted.keys()].filter(
    (key) => !candidates.some((candidate) => candidate.key === key),
  );
  if (unknown.length > 0) throw usageError(`--accept: nothing to resync for ${unknown.join(', ')}`);
  const resolved = candidates.map((candidate) => {
    const local = workItems.filter((item) => inBacklog(item, candidate.backlogUrl));
    const tagged = local.filter((item) =>
      plan.marker_tag === undefined
        ? hasTag(item, candidate.key) && hasTag(item, plan.generator)
        : isMarkedFor(item, candidate.key, plan.marker_tag),
    );
    const titled = local.filter((item) => item.title.trim() === candidate.title.trim());
    const options = tagged.length > 0 ? tagged : titled;
    const choice = accepted.get(candidate.key);
    if (choice !== undefined) {
      const picked = options.find((item) => item.id === choice);
      if (picked === undefined) {
        throw usageError(
          `--accept ${candidate.key}=${choice}: that work item is not among its matches`,
        );
      }
      return { candidate, match: { ...candidate, item: picked, how: 'accepted' as const } };
    }
    if (tagged.length === 1)
      return { candidate, match: { ...candidate, item: tagged[0], how: 'tag' as const } };
    if (options.length === 0) return { candidate, notFound: candidate };
    return {
      candidate,
      proposal: {
        key: candidate.key,
        title: candidate.title,
        reason: tagged.length > 1 ? ('several tagged' as const) : ('title only' as const),
        candidates: options,
      },
    };
  });
  const matches = resolved.flatMap((entry) =>
    'match' in entry && entry.match ? [entry.match] : [],
  );
  const ids = matches.map((match) => match.item.id);
  const repeated = ids.find((id, index) => ids.indexOf(id) !== index);
  if (repeated !== undefined)
    throw usageError(`work item #${repeated} would be mapped to two actions`);
  return {
    matches,
    proposals: resolved.flatMap((entry) =>
      'proposal' in entry && entry.proposal ? [entry.proposal] : [],
    ),
    notFound: resolved.flatMap((entry) =>
      'notFound' in entry && entry.notFound ? [entry.notFound] : [],
    ),
  };
};

const matchRecord = (match: Match): Published => ({
  key: match.key,
  title: match.title,
  work_item_id: match.item.id,
  rev: match.item.rev,
  url: match.item.url,
  backlog_url: match.backlogUrl,
  result: 'resynced',
});

const screenRows = (result: ResyncResult): string[][] => [
  ...result.proposals.map((proposal) => [
    cell(proposal.key),
    cell(proposal.title),
    cell(`proposal (${proposal.reason})`),
    proposal.candidates.map((item) => itemCell(item.id, item.url)).join(' '),
    cell(`needs a per-item yes: --accept ${proposal.key}=<id>`),
  ]),
  ...result.matches.map((match) => [
    cell(match.key),
    cell(match.title),
    cell(match.how),
    itemCell(match.item.id, match.item.url),
    cell('mapped without creating'),
  ]),
  ...result.notFound.map((candidate) => [
    cell(candidate.key),
    cell(candidate.title),
    cell('not found'),
    '-',
    cell('will be created after confirmation'),
  ]),
];

export const runResync = async (argv: readonly string[], deps: Deps): Promise<number> => {
  const args = parseArgs(
    argv,
    {
      plan: 'value',
      'work-items': 'list',
      'out-dir': 'value',
      accept: 'list',
      'generated-at': 'value',
    },
    RESYNC_USAGE,
  );
  const planPath = args.required('plan');
  const outDir = nodePath.resolve(args.required('out-dir'));
  const listPaths = args.list('work-items');
  if (listPaths.length === 0) throw usageError(`--work-items is required\nUsage: ${RESYNC_USAGE}`);
  const generatedAt = args.value('generated-at') ?? deps.now();
  if (Number.isNaN(Date.parse(generatedAt)))
    throw usageError('--generated-at must be an ISO 8601 date');
  const plan = parsePlan(await deps.files.readText(planPath), planPath);
  const lists = await Promise.all(
    listPaths.map(async (path) => parseWorkItemsList(await deps.files.readText(path), path)),
  );
  const workItems = lists.flatMap((list) => list.workItems);
  const result = matchCandidates(plan, workItems, parseAccepted(args.list('accept')));
  const window = {
    sinceDays: Math.min(...lists.map((list) => list.sinceDays ?? DEFAULT_SINCE_DAYS)),
    workItemsRead: workItems.length,
    truncated: lists.some((list) => list.truncated === true),
  };
  const warnings = [
    'published.json was lost: work items created by an earlier run may exist; duplicates may be created for actions that are not found',
    ...(window.truncated
      ? ['work-items-list was truncated: older work items may be missing from the window']
      : []),
    ...result.matches.map(
      (match) =>
        `${match.key}: matched work item #${match.item.id} by ${match.how === 'tag' ? 'its tags' : 'the per-item yes'} (resync)`,
    ),
    ...result.proposals.map(
      (proposal) => `${proposal.key}: ${proposal.reason} match found, waiting for a per-item yes`,
    ),
  ];
  const paths = {
    resynced: nodePath.join(outDir, 'resynced.json'),
    summary: nodePath.join(outDir, '.work', 'resync.json'),
    chat: nodePath.join(outDir, 'resync-chat.md'),
    report: nodePath.join(outDir, 'resync.md'),
  };
  const file = buildStandardFile<Published>({
    kind: 'published',
    generator: SKILL_NAME,
    generatedAt,
    records: result.matches.map((match) => matchRecord(match)),
    scope: { resync: true, plan_date: plan.plan_date, window },
    warnings,
  });
  const screen = renderScreen({
    heading: 'Resync of lost published.json',
    summary: `Window: last ${window.sinceDays} days, ${window.workItemsRead} work items read. ${result.matches.length} matched, ${result.proposals.length} proposed, ${result.notFound.length} not found.`,
    warnings,
    header: ['Action', 'Title', 'Match', 'Work item', 'Note'],
    rows: screenRows(result),
    statusColumn: 2,
    titleColumn: 1,
    rootDir: deps.cwd,
    chatPath: paths.chat,
    reportPath: paths.report,
    dataPath: paths.summary,
  });
  await deps.files.writeStandard(paths.resynced, file);
  await deps.files.writeText(paths.summary, `${JSON.stringify({ window, ...result }, null, 2)}\n`);
  await deps.files.writeText(paths.chat, screen.chat);
  await deps.files.writeText(paths.report, screen.report);
  deps.output.out(
    `${JSON.stringify(
      {
        runDir: outDir,
        resynced: paths.resynced,
        screen: paths.chat,
        report: paths.report,
        window,
        matched: result.matches.map((match) => ({
          key: match.key,
          id: match.item.id,
          how: match.how,
        })),
        proposals: result.proposals.map((proposal) => ({
          key: proposal.key,
          reason: proposal.reason,
          ids: proposal.candidates.map((item) => item.id),
        })),
        notFound: result.notFound.map((candidate) => candidate.key),
        warnings,
      },
      null,
      2,
    )}\n`,
  );
  return 0;
};
