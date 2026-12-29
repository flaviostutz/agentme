// `record`: turns the plan and the results of work-item-upsert and work-item-comment-create into
// published.json, one record per action, and prints the final screen.
import nodePath from 'node:path';

import { PLAN_SCHEMA, SKILL_NAME } from '../shared/constants';
import { usageError } from '../shared/errors';
import { buildStandardFile } from '../shared/skill-commons';
import type { Published, PublishedFile } from '../shared/skill-commons';

import { parseArgs } from './args';
import type { PlanFile, PlanItem } from './plan';
import type { Deps } from './ports';
import { cell, itemCell, renderScreen } from './render';

export const RECORD_USAGE =
  'record.ts --plan <plan.json> --out-dir <run-folder> [--results <upsert-results.json>] [--comment-results <comment-results.json>] [--generated-at <ISO date>]';

export type ItemResult = {
  index: number;
  status: 'verified' | 'already-present' | 'error';
  id?: number;
  url?: string;
  rev?: number;
  error?: string;
};

const EXTRA_FIELD_META = {
  payload_hash: {
    meaning: 'Hash of the published content, used to skip unchanged actions',
    sensitive: false,
  },
  reason: { meaning: 'Why the action was not written in the last run', sensitive: false },
};

const WRITTEN = new Set(['created', 'updated', 'resynced']);

const parseJson = (text: string, file: string): unknown => {
  try {
    return JSON.parse(text);
  } catch (error) {
    throw usageError(`${file}: not valid JSON: ${(error as Error).message}`);
  }
};

export const parsePlan = (text: string, file: string): PlanFile => {
  const plan = parseJson(text, file) as Partial<PlanFile>;
  if (plan?.schema !== PLAN_SCHEMA || !Array.isArray(plan.items)) {
    throw usageError(`${file}: not a plan file of this skill (expected schema ${PLAN_SCHEMA})`);
  }
  return plan as PlanFile;
};

export const parseResults = (text: string, file: string): ItemResult[] => {
  const results = parseJson(text, file);
  const valid =
    Array.isArray(results) &&
    results.every(
      (row) =>
        typeof row === 'object' &&
        row !== null &&
        Number.isInteger(row.index) &&
        ['verified', 'already-present', 'error'].includes(row.status),
    );
  if (!valid)
    throw usageError(`${file}: expected the JSON array printed by the Azure DevOps write script`);
  return results as ItemResult[];
};

type Built = { record: Published; warnings: string[] };

const omit = <T extends object>(value: T, name: string): T =>
  Object.fromEntries(Object.entries(value).filter(([entry]) => entry !== name)) as T;

const withoutReason = (record: Published): Published => omit(record, 'reason');

const mappingOf = (previous: Published | undefined): Partial<Published> =>
  previous?.work_item_id === undefined
    ? {}
    : {
        work_item_id: previous.work_item_id,
        ...(previous.rev === undefined ? {} : { rev: previous.rev }),
        ...(previous.url === undefined ? {} : { url: previous.url }),
        ...(previous.backlog_url === undefined ? {} : { backlog_url: previous.backlog_url }),
        ...(previous.payload_hash === undefined ? {} : { payload_hash: previous.payload_hash }),
      };

const carried = (item: PlanItem, reason: string | undefined): Built => {
  const { previous } = item;
  const note = reason === undefined || reason === 'unchanged' ? {} : { reason };
  if (previous?.work_item_id !== undefined) {
    return { record: { ...withoutReason(previous), ...note }, warnings: [] };
  }
  return {
    record: {
      key: item.key,
      title: item.title,
      result: 'skipped',
      reason: reason ?? 'not published',
    },
    warnings: [],
  };
};

const failed = (item: PlanItem, error: string): Built => ({
  record: {
    key: item.key,
    title: item.title,
    ...mappingOf(item.previous),
    result: 'failed',
    error,
  },
  warnings: [],
});

const staleWarning = (item: PlanItem, result: ItemResult): string =>
  `${item.key}: work item #${item.work_item_id} changed since rev ${item.expected_rev}` +
  `${result.rev === undefined ? '' : ` (now rev ${result.rev})`}; nothing was written. Read it again and ask before retrying`;

const writtenRecord = (item: PlanItem, result: ItemResult): Built => {
  const { previous } = item;
  const outcome = ((): Published['result'] => {
    if (item.operation === 'create') return 'created';
    if (result.status === 'already-present' && WRITTEN.has(previous?.result ?? ''))
      return previous?.result;
    return 'updated';
  })();
  const id = result.id ?? item.work_item_id;
  const url = result.url ?? item.work_item_url;
  const rev = result.rev ?? item.expected_rev;
  if (id === undefined || url === undefined)
    return failed(item, 'the write result has no work item id or url');
  return {
    record: {
      key: item.key,
      title: item.title,
      work_item_id: id,
      ...(rev === undefined ? {} : { rev }),
      url,
      ...(item.backlog_url === undefined ? {} : { backlog_url: item.backlog_url }),
      result: outcome,
      ...(item.payload_hash === undefined ? {} : { payload_hash: item.payload_hash }),
    },
    warnings: [],
  };
};

const commentedRecord = (item: PlanItem): Built => {
  const { previous } = item;
  const mapping = omit(mappingOf(previous), 'payload_hash');
  return {
    record: { key: item.key, title: item.title, ...mapping, result: 'resolved-commented' },
    warnings: [],
  };
};

const outcomeOf = (item: PlanItem, results: ItemResult[] | undefined): Built => {
  if (results === undefined) {
    return carried(item, 'not published: the batch was not run');
  }
  const result = results.find((row) => row.index === item.batch_index);
  if (result === undefined) return failed(item, 'no result returned for this item');
  if (result.status === 'error') {
    const error = result.error ?? 'unknown error';
    const built = failed(item, error);
    return error.startsWith('stale:')
      ? { ...built, warnings: [staleWarning(item, result)] }
      : built;
  }
  return item.operation === 'resolved-comment'
    ? commentedRecord(item)
    : writtenRecord(item, result);
};

export type RecordInput = {
  plan: PlanFile;
  planPath: string;
  results?: ItemResult[];
  commentResults?: ItemResult[];
  generatedAt: string;
};

export const buildPublished = (
  input: RecordInput,
): { file: PublishedFile; failed: Built[]; built: Built[] } => {
  const built = input.plan.items.map((item): Built => {
    if (item.operation === 'skip') return carried(item, item.reason);
    return outcomeOf(
      item,
      item.operation === 'resolved-comment' ? input.commentResults : input.results,
    );
  });
  const records = built.map((entry) => entry.record);
  const backlogs = [
    ...new Set(
      records.flatMap((record) => (record.backlog_url === undefined ? [] : [record.backlog_url])),
    ),
  ].sort();
  const file = buildStandardFile<Published>({
    kind: 'published',
    generator: SKILL_NAME,
    generatedAt: input.generatedAt,
    records,
    scope: {
      actions_file: input.plan.actions_file,
      ...(input.plan.previous_file === undefined
        ? {}
        : { previous_file: input.plan.previous_file }),
      plan_date: input.plan.plan_date,
      backlogs,
    },
    warnings: [...input.plan.warnings, ...built.flatMap((entry) => entry.warnings)],
    fieldMeta: EXTRA_FIELD_META,
  }) as PublishedFile;
  return { file, failed: built.filter((entry) => entry.record.result === 'failed'), built };
};

const PRIORITY: Record<string, number> = { failed: 0, skipped: 1 };

const noteOf = (record: Published): string =>
  record.error ?? (record.reason as string | undefined) ?? '-';

export const countResults = (records: readonly Published[]): Record<string, number> =>
  Object.fromEntries(
    ['created', 'updated', 'resynced', 'resolved-commented', 'skipped', 'failed'].map((result) => [
      result,
      records.filter((record) => record.result === result).length,
    ]),
  );

const finalScreen = (
  file: PublishedFile,
  paths: { chat: string; report: string; data: string },
  rootDir: string,
): { chat: string; report: string } => {
  const counts = countResults(file.records);
  const rows = [...file.records]
    .sort((a, b) => (PRIORITY[a.result ?? ''] ?? 2) - (PRIORITY[b.result ?? ''] ?? 2))
    .map((record) => [
      cell(record.key),
      cell(record.title),
      cell(record.result),
      itemCell(record.work_item_id, record.url),
      cell(noteOf(record)),
    ]);
  return renderScreen({
    heading: 'Publish result',
    summary: `${counts.created} created, ${counts.updated} updated, ${counts.resynced} resynced, ${counts['resolved-commented']} commented as resolved, ${counts.skipped} skipped, ${counts.failed} failed.`,
    warnings: file.warnings,
    header: ['Action', 'Title', 'Result', 'Work item', 'Note'],
    rows,
    statusColumn: 2,
    titleColumn: 1,
    rootDir,
    chatPath: paths.chat,
    reportPath: paths.report,
    dataPath: paths.data,
  });
};

export const runRecord = async (argv: readonly string[], deps: Deps): Promise<number> => {
  const args = parseArgs(
    argv,
    {
      plan: 'value',
      'out-dir': 'value',
      results: 'value',
      'comment-results': 'value',
      'generated-at': 'value',
    },
    RECORD_USAGE,
  );
  const planPath = args.required('plan');
  const outDir = nodePath.resolve(args.required('out-dir'));
  const readResults = async (flag: string): Promise<ItemResult[] | undefined> => {
    const path = args.value(flag);
    return path === undefined ? undefined : parseResults(await deps.files.readText(path), path);
  };
  const generatedAt = args.value('generated-at') ?? deps.now();
  if (Number.isNaN(Date.parse(generatedAt)))
    throw usageError('--generated-at must be an ISO 8601 date');
  const plan = parsePlan(await deps.files.readText(planPath), planPath);
  const results = await readResults('results');
  const commentResults = await readResults('comment-results');
  const { file, failed: failures } = buildPublished({
    plan,
    planPath,
    ...(results === undefined ? {} : { results }),
    ...(commentResults === undefined ? {} : { commentResults }),
    generatedAt,
  });
  const paths = {
    published: nodePath.join(outDir, 'published.json'),
    chat: nodePath.join(outDir, 'chat.md'),
    report: nodePath.join(outDir, 'report.md'),
  };
  const screen = finalScreen(
    file,
    {
      chat: paths.chat,
      report: paths.report,
      data: paths.published,
    },
    deps.cwd,
  );
  await deps.files.writeStandard(paths.published, file);
  await deps.files.writeText(paths.chat, screen.chat);
  await deps.files.writeText(paths.report, screen.report);
  deps.output.out(
    `${JSON.stringify(
      {
        runDir: outDir,
        published: paths.published,
        screen: paths.chat,
        report: paths.report,
        counts: countResults(file.records),
        failed: failures.map((entry) => ({ key: entry.record.key, error: entry.record.error })),
        skipped: file.records
          .filter((record) => record.result === 'skipped')
          .map((record) => ({ key: record.key, reason: record.reason })),
        warnings: file.warnings,
      },
      null,
      2,
    )}\n`,
  );
  return failures.length > 0 ? 1 : 0;
};
