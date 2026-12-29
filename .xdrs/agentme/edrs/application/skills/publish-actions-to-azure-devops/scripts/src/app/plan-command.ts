// `plan`: reads actions.json (and the previous published.json), classifies every action and writes
// the batch files and the dry-run screens. Nothing is sent to Azure DevOps.
import nodePath from 'node:path';

import type { ActionsFile, PublishedFile } from '../shared/skill-commons';
import { usageError } from '../shared/errors';

import { parseArgs } from './args';
import { loadConfig, normalizeBacklogUrl, workItemType } from './config';
import { buildPlan, type PlanFile, type PlanItem } from './plan';
import type { Deps } from './ports';
import { cell, renderScreen } from './render';

export const PLAN_USAGE =
  'plan.ts --actions <actions.json> --out-dir <run-folder> [--previous <published.json>] [--config <file>] [--backlog-url <url>] [--area-path <path>] [--iteration-path <path>] [--type <work item type>] [--approve-sensitive <key,...>] [--exclude <key,...>] [--expected-rev <key>=<rev>,...] [--report <actions.md>] [--skill-name <skill>]';

const projectOf = (url: string | undefined): string =>
  url === undefined ? '-' : decodeURIComponent(url.split('/').findLast(Boolean) ?? '-');

const operationText = (item: PlanItem): string => {
  const id = item.work_item_id === undefined ? '' : ` #${item.work_item_id}`;
  if (item.operation === 'skip') return `skip (${item.reason ?? 'unchanged'})`;
  if (item.operation === 'resolved-comment') return `comment on${id} (resolved)`;
  if (item.parent_id === undefined) return `${item.operation}${id}`;
  return item.operation === 'create'
    ? `create (parent #${item.parent_id})`
    : `${item.operation}${id} (parent unchanged)`;
};

const itemYesText = (item: PlanItem): string => {
  if (!item.needsItemYes) return '-';
  return item.itemYesGiven ? 'given' : 'required';
};

export const countsOf = (items: readonly PlanItem[]): Record<string, number> =>
  Object.fromEntries(
    ['create', 'update', 'skip', 'resolved-comment'].map((operation) => [
      operation,
      items.filter((item) => item.operation === operation).length,
    ]),
  );

const planSummary = (plan: PlanFile): string => {
  const counts = countsOf(plan.items);
  const needing = plan.items.filter((item) => item.needsItemYes && !item.itemYesGiven);
  return [
    `Plan of ${plan.plan_date} from ${plan.generator} for ${plan.work_item_type} work items:`,
    `${counts.create} create, ${counts.update} update, ${counts.skip} skip, ${counts['resolved-comment']} comment on resolved.`,
    needing.length > 0
      ? `Per-item yes required for ${needing.map((item) => item.key).join(', ')}.`
      : '',
  ]
    .join(' ')
    .trim();
};

const keysOf = (actions: ActionsFile, names: string[], flag: string): Set<string> => {
  const known = new Set(actions.records.map((action) => action.key));
  const unknown = names.filter((name) => !known.has(name));
  if (unknown.length > 0) throw usageError(`--${flag}: no such action key: ${unknown.join(', ')}`);
  return new Set(names);
};

const revsOf = (actions: ActionsFile, pairs: string[]): Map<string, number> => {
  const keys = keysOf(
    actions,
    pairs.map((pair) => pair.split('=')[0] ?? ''),
    'expected-rev',
  );
  return new Map(
    pairs.map((pair) => {
      const rev = Number(pair.split('=')[1]);
      if (!keys.has(pair.split('=')[0] ?? '') || !Number.isInteger(rev) || rev < 1) {
        throw usageError(`--expected-rev expects <action key>=<rev>, got ${JSON.stringify(pair)}`);
      }
      return [pair.split('=')[0] ?? '', rev];
    }),
  );
};

export const runPlan = async (argv: readonly string[], deps: Deps): Promise<number> => {
  const args = parseArgs(
    argv,
    {
      actions: 'value',
      'out-dir': 'value',
      previous: 'value',
      config: 'value',
      'backlog-url': 'value',
      'area-path': 'value',
      'iteration-path': 'value',
      type: 'value',
      'approve-sensitive': 'list',
      exclude: 'list',
      'expected-rev': 'list',
      report: 'value',
      'skill-name': 'value',
    },
    PLAN_USAGE,
  );
  const actionsPath = args.required('actions');
  const outDir = nodePath.resolve(args.required('out-dir'));
  const config = await loadConfig(deps.files, args.value('config'));
  const backlog = args.value('backlog-url');
  if (backlog === undefined && config.routing.length === 0) {
    throw usageError(
      `give --backlog-url or a --config file with routing rows\nUsage: ${PLAN_USAGE}`,
    );
  }
  const actions = (await deps.files.readStandard(actionsPath, 'actions')) as ActionsFile;
  const previousPath = args.value('previous');
  const previous =
    previousPath === undefined
      ? undefined
      : ((await deps.files.readStandard(previousPath, 'published')) as PublishedFile);
  const skillName = args.value('skill-name');
  if (skillName !== undefined && config.marker_tag === undefined) {
    throw usageError(`--skill-name needs a marker_tag in the --config file\nUsage: ${PLAN_USAGE}`);
  }
  const reportPath = args.value('report');
  const report = reportPath === undefined ? undefined : await deps.files.readText(reportPath);
  const expectedRevs = revsOf(actions, args.list('expected-rev'));
  const { plan, items, comments } = buildPlan({
    actions,
    actionsPath,
    ...(previous === undefined ? {} : { previous }),
    ...(previousPath === undefined ? {} : { previousPath }),
    config,
    flags: {
      ...(backlog === undefined
        ? {}
        : { backlogUrl: normalizeBacklogUrl(backlog, '--backlog-url') }),
      ...(args.value('area-path') === undefined ? {} : { areaPath: args.value('area-path') }),
      ...(args.value('iteration-path') === undefined
        ? {}
        : { iterationPath: args.value('iteration-path') }),
    },
    type: workItemType(config, args.value('type')),
    approveSensitive: keysOf(actions, args.list('approve-sensitive'), 'approve-sensitive'),
    exclude: keysOf(actions, args.list('exclude'), 'exclude'),
    expectedRevs,
    ...(report === undefined ? {} : { report }),
    ...(skillName === undefined ? {} : { skillName }),
  });
  const notUpdates = [...expectedRevs.keys()].filter(
    (key) => plan.items.find((item) => item.key === key)?.operation !== 'update',
  );
  if (notUpdates.length > 0) {
    throw usageError(`--expected-rev: ${notUpdates.join(', ')} is not planned as an update`);
  }
  const paths = {
    plan: nodePath.join(outDir, '.work', 'plan.json'),
    items: nodePath.join(outDir, '.work', 'items.json'),
    comments: nodePath.join(outDir, '.work', 'comments.json'),
    chat: nodePath.join(outDir, 'dry-run-chat.md'),
    report: nodePath.join(outDir, 'dry-run.md'),
  };
  const screen = renderScreen({
    heading: 'Dry run: nothing was published',
    summary: planSummary(plan),
    warnings: plan.warnings,
    header: ['Action', 'Title', 'Backlog', 'Urgency', 'Operation', 'Per-item yes'],
    statusColumn: 4,
    titleColumn: 1,
    rows: plan.items.map((item) => [
      cell(item.key),
      cell(item.title),
      cell(projectOf(item.backlog_url ?? item.previous?.backlog_url)),
      cell(item.urgency),
      cell(operationText(item)),
      cell(itemYesText(item)),
    ]),
    rootDir: deps.cwd,
    chatPath: paths.chat,
    reportPath: paths.report,
    dataPath: paths.plan,
  });
  const json = (value: unknown): string => `${JSON.stringify(value, null, 2)}\n`;
  await deps.files.writeText(paths.plan, json(plan));
  await deps.files.writeText(paths.items, json(items));
  await deps.files.writeText(paths.comments, json(comments));
  await deps.files.writeText(paths.chat, screen.chat);
  await deps.files.writeText(paths.report, screen.report);
  deps.output.out(
    json({
      runDir: outDir,
      plan: paths.plan,
      items: paths.items,
      comments: paths.comments,
      screen: paths.chat,
      report: paths.report,
      counts: countsOf(plan.items),
      needsItemYes: plan.items
        .filter((item) => item.needsItemYes && !item.itemYesGiven)
        .map((item) => item.key),
      lostPrevious: plan.lost_previous,
      warnings: plan.warnings,
    }),
  );
  return 0;
};
