// Classifies every action of a plan against the previous published.json and builds the batch
// files for work-item-upsert and work-item-comment-create. Pure: no I/O.
import { PLAN_SCHEMA, SKILL_NAME } from '../shared/constants';
import type { ActionsFile, Published, PublishedFile } from '../shared/skill-commons';

import {
  destinationOf,
  priorityOf,
  type Config,
  type Destination,
  type RouteFlags,
} from './config';
import { buildPayload, type Payload } from './payload';

export type Operation = 'create' | 'update' | 'skip' | 'resolved-comment';

export type PlanItem = {
  key: string;
  title: string;
  operation: Operation;
  // Why nothing is written; `unchanged` is the normal reason.
  reason?: string;
  group?: string;
  urgency?: string;
  sensitive: boolean;
  // True when the action is sensitive and would be written: it needs its own yes.
  needsItemYes: boolean;
  itemYesGiven: boolean;
  backlog_url?: string;
  payload_hash?: string;
  work_item_id?: number;
  work_item_url?: string;
  expected_rev?: number;
  // Position in items.json (create, update) or comments.json (resolved-comment).
  batch_index?: number;
  previous?: Published;
};

export type PlanFile = {
  schema: typeof PLAN_SCHEMA;
  generator: string;
  plan_date: string;
  actions_file: string;
  previous_file?: string;
  lost_previous: boolean;
  work_item_type: string;
  warnings: string[];
  items: PlanItem[];
};

export type UpsertItem = {
  projectUrl?: string;
  type?: string;
  workItemUrl?: string;
  expectedRev?: number;
  title: string;
  description: string;
  tags: string[];
  areaPath?: string;
  iterationPath?: string;
  priority?: number;
};

export type CommentItem = { workItemUrl: string; body: string };

export type PlanInput = {
  actions: ActionsFile;
  actionsPath: string;
  previous?: PublishedFile;
  previousPath?: string;
  config: Config;
  flags: RouteFlags;
  type: string;
  approveSensitive: ReadonlySet<string>;
  exclude: ReadonlySet<string>;
  // Rev read again after a stale conflict and confirmed by the human, by action key.
  expectedRevs: ReadonlyMap<string, number>;
};

export type PlanOutput = { plan: PlanFile; items: UpsertItem[]; comments: CommentItem[] };

const WRITTEN = new Set(['created', 'updated', 'resynced']);

const isMapped = (record: Published): boolean =>
  record.work_item_id !== undefined &&
  record.url !== undefined &&
  record.result !== 'resolved-commented';

type Decision = { operation: Operation; reason?: string; warnings: string[] };

const decideWrite = (
  key: string,
  destination: Destination,
  payload: Payload,
  previous: Published | undefined,
): Decision => {
  if (previous === undefined || !isMapped(previous)) {
    const warnings =
      previous?.result === 'resolved-commented'
        ? [
            `${key}: reappeared after its work item #${previous.work_item_id} was commented as resolved; a new work item is created`,
          ]
        : [];
    return { operation: 'create', warnings };
  }
  if (previous.backlog_url !== destination.backlogUrl) {
    return {
      operation: 'create',
      warnings: [
        `${key}: now routed to another backlog; work item #${previous.work_item_id} stays in the old one`,
      ],
    };
  }
  if (previous.payload_hash === payload.hash && WRITTEN.has(previous.result ?? '')) {
    return { operation: 'skip', reason: 'unchanged', warnings: [] };
  }
  if (previous.rev === undefined) {
    return {
      operation: 'skip',
      reason: `the record of #${previous.work_item_id} has no rev: read the work item first`,
      warnings: [],
    };
  }
  return { operation: 'update', warnings: [] };
};

const upsertOf = (
  operation: Operation,
  payload: Payload,
  destination: Destination,
  type: string,
  previous: Published | undefined,
): UpsertItem => {
  const { title, description, tags, areaPath, iterationPath, priority } = payload;
  const content = {
    title,
    description,
    tags,
    ...(areaPath === undefined ? {} : { areaPath }),
    ...(iterationPath === undefined ? {} : { iterationPath }),
    ...(priority === undefined ? {} : { priority }),
  };
  return operation === 'update' && previous !== undefined
    ? { workItemUrl: previous.url, expectedRev: previous.rev, ...content }
    : { projectUrl: destination.backlogUrl, type, ...content };
};

type Planned = { item: PlanItem; upsert?: UpsertItem; warnings: string[] };

const planAction = (
  input: PlanInput,
  action: ActionsFile['records'][number],
  recorded: Published | undefined,
): Planned => {
  const confirmedRev = input.expectedRevs.get(action.key);
  const previous =
    recorded === undefined || confirmedRev === undefined
      ? recorded
      : { ...recorded, rev: confirmedRev };
  const sensitive = action.sensitive === true;
  const common = {
    key: action.key,
    title: action.title,
    ...(action.support_group === undefined ? {} : { group: action.support_group }),
    ...(action.urgency === undefined ? {} : { urgency: action.urgency }),
    sensitive,
    ...(recorded === undefined ? {} : { previous: recorded }),
  };
  const skip = (reason: string, warnings: string[] = []): Planned => ({
    item: { ...common, operation: 'skip', reason, needsItemYes: false, itemYesGiven: false },
    warnings,
  });
  const date = input.actions.generated_at.slice(0, 10);
  const destination = destinationOf(input.config, input.flags, action.support_group);
  if (destination === undefined) {
    return skip(
      `no backlog for the support group ${JSON.stringify(action.support_group ?? '(none)')}: add a routing row or --backlog-url`,
    );
  }
  if (input.exclude.has(action.key)) return skip('excluded by the user');
  const built = buildPayload(
    input.actions,
    action,
    destination,
    input.type,
    date,
    priorityOf(input.config, action.severity),
  );
  if (built.payload === undefined) {
    return skip(`blocked: ${built.blocked}`, [`${action.key}: blocked: ${built.blocked}`]);
  }
  const { payload } = built;
  const decision = decideWrite(action.key, destination, payload, previous);
  const warnings = [...built.warnings, ...decision.warnings];
  if (decision.operation === 'skip') return skip(decision.reason ?? 'unchanged', warnings);
  const given = input.approveSensitive.has(action.key);
  if (sensitive && !given) {
    return {
      item: {
        ...common,
        operation: 'skip',
        reason: 'sensitive: waiting for a per-item yes',
        needsItemYes: true,
        itemYesGiven: false,
        backlog_url: destination.backlogUrl,
      },
      warnings,
    };
  }
  return {
    item: {
      ...common,
      operation: decision.operation,
      needsItemYes: sensitive,
      itemYesGiven: sensitive,
      backlog_url: destination.backlogUrl,
      payload_hash: payload.hash,
      ...(decision.operation === 'update' && previous !== undefined
        ? {
            work_item_id: previous.work_item_id,
            work_item_url: previous.url,
            expected_rev: previous.rev,
          }
        : {}),
    },
    upsert: upsertOf(decision.operation, payload, destination, input.type, previous),
    warnings,
  };
};

const resolvedBody = (key: string, planDate: string): string =>
  `Action plan of ${planDate}: the action ${key} is no longer in the plan, so it looks resolved. ` +
  `Please verify it and close this work item when it is. Posted by ${SKILL_NAME}.`;

const resolvedItems = (
  input: PlanInput,
  planDate: string,
): { item: PlanItem; comment?: CommentItem }[] => {
  const current = new Set(input.actions.records.map((action) => action.key));
  return (input.previous?.records ?? [])
    .filter((record) => !current.has(record.key))
    .flatMap((record): { item: PlanItem; comment?: CommentItem }[] => {
      const base = {
        key: record.key,
        title: record.title,
        sensitive: false,
        needsItemYes: false,
        itemYesGiven: false,
        previous: record,
      };
      if (record.result === 'resolved-commented') {
        return [{ item: { ...base, operation: 'skip' as const, reason: 'unchanged' } }];
      }
      if (!isMapped(record)) return [];
      return [
        {
          item: {
            ...base,
            operation: 'resolved-comment' as const,
            work_item_id: record.work_item_id,
            work_item_url: record.url,
            ...(record.backlog_url === undefined ? {} : { backlog_url: record.backlog_url }),
          },
          comment: { workItemUrl: record.url ?? '', body: resolvedBody(record.key, planDate) },
        },
      ];
    });
};

const isUpsert = (item: PlanItem): boolean =>
  item.operation === 'create' || item.operation === 'update';

// Position of an item inside its batch file: the count of earlier items of the same batch.
const withBatchIndex = (items: PlanItem[]): PlanItem[] =>
  items.map((item, position) => {
    const sameBatch = (other: PlanItem): boolean =>
      isUpsert(item) ? isUpsert(other) : other.operation === item.operation;
    if (!isUpsert(item) && item.operation !== 'resolved-comment') return item;
    return {
      ...item,
      batch_index: items.slice(0, position).filter((other) => sameBatch(other)).length,
    };
  });

export const buildPlan = (input: PlanInput): PlanOutput => {
  const previousByKey = new Map(
    (input.previous?.records ?? []).map((record) => [record.key, record]),
  );
  const planDate = input.actions.generated_at.slice(0, 10);
  const planned = input.actions.records.map((action) =>
    planAction(input, action, previousByKey.get(action.key)),
  );
  const resolved = resolvedItems(input, planDate);
  const upserts = planned.flatMap((entry) => (entry.upsert === undefined ? [] : [entry.upsert]));
  const comments = resolved.flatMap((entry) =>
    entry.comment === undefined ? [] : [entry.comment],
  );
  const items = withBatchIndex([
    ...planned.map((entry) => entry.item),
    ...resolved.map((entry) => entry.item),
  ]);
  const reused = input.actions.records.filter(
    (action) => action.change === 'unchanged' || action.change === 'changed',
  ).length;
  const lost = input.previous === undefined && reused > 0;
  const warnings = [
    ...input.actions.warnings,
    ...(input.previous?.scope.resync === true ? input.previous.warnings : []),
    ...(lost
      ? [
          `no published.json for a plan that was proposed before (${reused} action(s) existed in the previous plan): there is no record of the previous run, so duplicates may be created; run resync first`,
        ]
      : []),
    ...planned.flatMap((entry) => entry.warnings),
  ];
  return {
    plan: {
      schema: 'publish-plan/1',
      generator: input.actions.generator,
      plan_date: planDate,
      actions_file: input.actionsPath,
      ...(input.previousPath === undefined ? {} : { previous_file: input.previousPath }),
      lost_previous: lost,
      work_item_type: input.type,
      warnings,
      items,
    },
    items: upserts,
    comments,
  };
};
