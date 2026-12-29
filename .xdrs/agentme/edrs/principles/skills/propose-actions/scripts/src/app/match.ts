import nodePath from 'node:path';

import {
  ACTIONS_FILE,
  ANALYSIS_FILE,
  CANDIDATES_FILE,
  COMPUTED_ATTRIBUTES,
  MATCH_FILE,
  SCHEMA_VERSION,
} from '../shared/constants';
import { usageError } from '../shared/errors';
import type { Action, FindingRef } from '../shared/skill-commons';
import type { Analysis, CandidateFinding, Candidates } from '../shared/types';

import { parseArgs, requireValue } from './args';
import { joinPath, readActionRecords, readJson, refId, resolvePath, writeJson } from './files';
import { hintOf, loadHints } from './hints';
import { isPlaceholder } from './plan';
import type { Command, Deps } from './ports';
import { loadRun } from './run';
import type { Run } from './run';
import { MIN_OVERLAP } from './standard-compare';

export type Verdict = 'unchanged' | 'update' | 'gone';

export type MatchFile = {
  schema_version: number;
  previous: string | null;
  warnings: string[];
  budget: { detail_top: number; reused: number; to_detail: number };
  forced: { new: string[]; redo: string[] };
  actions: {
    key: string;
    verdict: Verdict;
    kept: number;
    added: string[];
    removed: string[];
    reasons: string[];
  }[];
  carried: string[];
  new_findings: string[];
  // Carried actions whose text must be reviewed with upsert-action before `check` passes.
  pending_patch: { key: string; reasons: string[] }[];
  patched: string[];
  // Actions that gained too many findings: the agent may split them with `--new`.
  review: { key: string; reason: string }[];
  detail_clusters: string[];
  research: {
    cluster: string;
    label: string;
    detail: boolean;
    new_findings: number;
    support_groups: string[];
    types: string[];
    resources: number;
    sensitive: boolean;
    hints: number;
    reusable_context: string | null;
  }[];
};

type Previous = {
  name: string;
  actions: Action[];
  findings: Map<string, CandidateFinding> | undefined;
};

const list = (value: string | undefined): string[] =>
  (value ?? '')
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean);

const unique = <T>(values: readonly T[]): T[] => [...new Set(values)];

// Findings of the same support group, type and resource are the same kind of work.
const tupleOf = (
  finding: Pick<CandidateFinding, 'support_group' | 'type' | 'resource'>,
): string | null => {
  const parts = [finding.support_group, finding.type, finding.resource].map((part) => part ?? '');
  return parts.every((part) => part === '') ? null : JSON.stringify(parts);
};

const withoutComputed = (action: Action): Action =>
  Object.fromEntries(
    Object.entries(action).filter(([name]) => ![...COMPUTED_ATTRIBUTES, 'assumed'].includes(name)),
  ) as Action;

// The previous analysis, or the records of its plan without the attributes that build computes.
const previousActions = async (deps: Deps, analysis: string, plan: string): Promise<Action[]> => {
  if (await deps.store.exists(analysis)) {
    const file = await readJson<Analysis>(deps.store, analysis);
    return file.actions;
  }
  const records = await readActionRecords(deps.store, plan);
  return records.map((record) => withoutComputed(record));
};

const previousFindings = async (
  deps: Deps,
  path: string,
): Promise<Map<string, CandidateFinding> | undefined> => {
  if (!(await deps.store.exists(path))) return undefined;
  const file = await readJson<Candidates>(deps.store, path);
  return new Map(file.pending.map((item) => [refId(item), item]));
};

const loadPrevious = async (deps: Deps, path: string): Promise<Previous> => {
  const abs = resolvePath(deps.cwd, path);
  const isDir = await deps.store.isDirectory(abs);
  const plan = isDir ? joinPath(abs, ACTIONS_FILE) : abs;
  const dir = isDir ? abs : nodePath.dirname(abs);
  if (!(await deps.store.exists(plan))) throw usageError(`--previous ${plan} does not exist`);
  const analysis = joinPath(dir, ANALYSIS_FILE);
  const actions = await previousActions(deps, analysis, plan);
  const findings = await previousFindings(deps, joinPath(dir, CANDIDATES_FILE));
  return {
    name: nodePath.basename(dir),
    actions: actions.filter((action) => !isPlaceholder(action)),
    findings,
  };
};

// match.json of an earlier run of the command in this folder, to allow a rerun with other flags.
export const readMatch = async (deps: Deps, dir: string): Promise<MatchFile | undefined> => {
  const path = joinPath(dir, MATCH_FILE);
  return (await deps.store.exists(path)) ? readJson<MatchFile>(deps.store, path) : undefined;
};

const checkRerun = async (deps: Deps, run: Run): Promise<void> => {
  if (run.analysis.actions.length === 0) return;
  const prior = await readMatch(deps, run.dir);
  const foreign = run.analysis.actions.filter((action) => !prior?.carried.includes(action.key));
  if (prior === undefined || foreign.length > 0 || prior.patched.length > 0) {
    throw usageError(
      `${ANALYSIS_FILE} already holds actions that match did not carry, or reviewed ones: match only runs before upsert-action`,
    );
  }
};

const attributesChanged = (before: CandidateFinding, now: CandidateFinding): boolean =>
  before.severity !== now.severity ||
  before.state !== now.state ||
  before.target_date !== now.target_date;

type Assignment = {
  // pending finding id -> key of the previous action that keeps it
  fit: Map<string, string>;
  ownerOf: Map<string, string>;
};

const assign = (
  run: Run,
  previous: Previous,
  excluded: ReadonlySet<string>,
  forcedNew: ReadonlySet<string>,
): Assignment => {
  const reusable = previous.actions.filter((action) => !excluded.has(action.key));
  const ownerOf = new Map<string, string>();
  for (const action of reusable) {
    for (const ref of action.findings) {
      if (!forcedNew.has(refId(ref))) ownerOf.set(refId(ref), action.key);
    }
  }
  const byTuple = new Map<string, Map<string, number>>();
  for (const action of reusable) {
    for (const ref of action.findings) {
      const meta = previous.findings?.get(refId(ref));
      const tuple = meta === undefined ? null : tupleOf(meta);
      if (tuple === null) continue;
      const sizes = byTuple.get(tuple) ?? new Map<string, number>();
      sizes.set(action.key, action.findings.length);
      byTuple.set(tuple, sizes);
    }
  }
  const fit = new Map<string, string>();
  for (const [id, finding] of run.pending) {
    if (forcedNew.has(id)) continue;
    const owner = ownerOf.get(id);
    if (owner !== undefined) {
      fit.set(id, owner);
      continue;
    }
    const tuple = tupleOf(finding);
    const sizes = tuple === null ? undefined : byTuple.get(tuple);
    if (sizes === undefined) continue;
    const [best] = [...sizes.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
    fit.set(id, best[0]);
  }
  return { fit, ownerOf };
};

type Carry = { action: Action; verdict: Verdict; entry: MatchFile['actions'][number] };

const changedCount = (run: Run, previous: Previous, kept: readonly FindingRef[]): number =>
  kept.filter((ref) => {
    const before = previous.findings?.get(refId(ref));
    const now = run.pending.get(refId(ref));
    return before !== undefined && now !== undefined && attributesChanged(before, now);
  }).length;

// An action with findings, with the findings that still fit it and the ones that joined it.
const carryOne = (
  run: Run,
  previous: Previous,
  action: Action,
  assignment: Assignment,
  gained: readonly string[],
): Carry | null => {
  const kept = action.findings.filter((ref) => assignment.fit.get(refId(ref)) === action.key);
  if (kept.length + gained.length === 0) return null;
  const removed = action.findings.filter((ref) => !kept.includes(ref)).map((ref) => refId(ref));
  const reasons = [
    ...(gained.length > 0 ? [`${gained.length} finding(s) added`] : []),
    ...(removed.length > 0 ? [`${removed.length} finding(s) removed`] : []),
  ];
  const changed = changedCount(run, previous, kept);
  if (changed > 0) reasons.push(`${changed} finding(s) changed severity, state or target date`);
  const verdict: Verdict = reasons.length === 0 ? 'unchanged' : 'update';
  return {
    action: {
      ...action,
      findings: [
        ...kept,
        ...gained.map((id) => {
          const finding = run.pending.get(id) as CandidateFinding;
          return { producer: finding.producer, key: finding.key };
        }),
      ],
    },
    verdict,
    entry: { key: action.key, verdict, kept: kept.length, added: [...gained], removed, reasons },
  };
};

// An owner or research action without findings stays while a carried action is linked to it.
const carryBare = (
  previous: Previous,
  excluded: ReadonlySet<string>,
  live: Map<string, Carry>,
): void => {
  const bare = previous.actions.filter(
    (action) => action.findings.length === 0 && !excluded.has(action.key),
  );
  let grown = true;
  while (grown) {
    grown = false;
    for (const action of bare) {
      const linked =
        (action.depends_on ?? []).some((key) => live.has(key)) ||
        [...live.values()].some((item) => (item.action.depends_on ?? []).includes(action.key));
      if (live.has(action.key) || !linked) continue;
      live.set(action.key, {
        action,
        verdict: 'unchanged',
        entry: {
          key: action.key,
          verdict: 'unchanged',
          kept: 0,
          added: [],
          removed: [],
          reasons: [],
        },
      });
      grown = true;
    }
  }
};

const carryOf = (
  run: Run,
  previous: Previous,
  excluded: ReadonlySet<string>,
  assignment: Assignment,
): Carry[] => {
  const added = new Map<string, string[]>();
  for (const [id, key] of assignment.fit) {
    if (assignment.ownerOf.get(id) === undefined) added.set(key, [...(added.get(key) ?? []), id]);
  }
  const live = new Map<string, Carry>();
  for (const action of previous.actions) {
    if (excluded.has(action.key) || action.findings.length === 0) continue;
    const carry = carryOne(run, previous, action, assignment, added.get(action.key) ?? []);
    if (carry !== null) live.set(action.key, carry);
  }
  carryBare(previous, excluded, live);
  return [...live.values()];
};

type Relinked = Carry & { droppedDeps: string[] };

// The carried actions keep only the links to actions that are carried or redone.
const relinked = (
  carries: readonly Carry[],
  keep: (keys: string[] | undefined) => string[] | undefined,
  goneKeys: ReadonlySet<string>,
): Relinked[] =>
  carries.map((item) => {
    const dropped = (item.action.depends_on ?? []).filter((key) => goneKeys.has(key));
    const related = keep(item.action.related);
    return {
      ...item,
      action: {
        ...item.action,
        ...(item.action.depends_on === undefined
          ? {}
          : { depends_on: keep(item.action.depends_on) }),
        ...(related === undefined ? {} : { related }),
      },
      droppedDeps: dropped,
    };
  });

const patchOf = (carried: readonly Relinked[]): { key: string; reasons: string[] }[] =>
  carried
    .map((item) => ({
      key: item.action.key,
      reasons: [
        ...item.entry.reasons,
        ...(item.droppedDeps.length > 0
          ? [`depended on ${item.droppedDeps.join(', ')}, which is gone`]
          : []),
      ],
    }))
    .filter((item) => item.reasons.length > 0);

// An action that gained mostly new findings may be a different piece of work.
const reviewOf = (carries: readonly Carry[]): { key: string; reason: string }[] =>
  carries
    .filter((item) => {
      const total = item.entry.kept + item.entry.added.length;
      return item.entry.added.length > 0 && item.entry.added.length / total > MIN_OVERLAP;
    })
    .map((item) => ({
      key: item.action.key,
      reason: `${item.entry.added.length} of its ${item.entry.kept + item.entry.added.length} findings are new: split them with --new if they are another piece of work`,
    }));

// The carried action that already studied the same support group, type and resource as the new findings.
const reusableOf = (
  carried: readonly Carry[],
  previous: Previous | undefined,
  members: readonly CandidateFinding[],
): string | null => {
  const tuples = new Set(members.map((member) => tupleOf(member)));
  const found = carried.find(
    (item) =>
      item.action.context_map !== undefined &&
      item.action.findings.some((ref) => {
        const meta = previous?.findings?.get(refId(ref));
        return meta !== undefined && tuples.has(tupleOf(meta));
      }),
  );
  return found?.action.key ?? null;
};

// The facts the agent needs to decide which research items to run for a cluster of new findings.
const researchOf = (
  run: Run,
  cluster: Run['candidates']['clusters'][number],
  members: readonly CandidateFinding[],
  extra: { detail: boolean; hints: Parameters<typeof hintOf>[0]; reusable: string | null },
): MatchFile['research'][number] => ({
  cluster: cluster.id,
  label: cluster.label,
  detail: extra.detail,
  new_findings: members.length,
  support_groups: unique(members.flatMap((member) => member.support_group ?? [])),
  types: unique(members.flatMap((member) => member.type ?? [])),
  resources: unique(members.flatMap((member) => member.resource ?? [])).length,
  sensitive: members.some(
    (member) => member.type !== undefined && run.config.sensitive_types.includes(member.type),
  ),
  hints: members.filter(
    (member) => hintOf(extra.hints, member, run.config.sensitive_types)?.status === 'fetched',
  ).length,
  reusable_context: extra.reusable,
});

type Inputs = {
  forcedNew: Set<string>;
  redo: Set<string>;
  previous: Previous | undefined;
  known: Set<string>;
  warnings: string[];
};

// The flags of the command, checked against the pending findings and the previous plan.
const inputsOf = async (
  deps: Deps,
  run: Run,
  values: Record<string, string | undefined>,
): Promise<Inputs> => {
  const forcedNew = new Set(list(values.new));
  const redo = new Set(list(values.redo));
  const unknownNew = [...forcedNew].filter((id) => !run.pending.has(id));
  if (unknownNew.length > 0)
    throw usageError(`--new ${unknownNew.join(', ')}: not pending findings (producer:key)`);
  const previous =
    values.previous === undefined ? undefined : await loadPrevious(deps, values.previous);
  const known = new Set(previous?.actions.map((action) => action.key));
  const unknownRedo = [...redo].filter((key) => !known.has(key));
  if (unknownRedo.length > 0)
    throw usageError(`--redo ${unknownRedo.join(', ')}: not actions of the previous plan`);
  const warnings =
    previous !== undefined && previous.findings === undefined
      ? [
          `previous run has no ${CANDIDATES_FILE}: findings are fitted by key only, new findings never join an action`,
        ]
      : [];
  return { forcedNew, redo, previous, known, warnings };
};

export const runMatch: Command = async (argv, deps) => {
  const args = parseArgs(argv, { values: ['out-dir', 'previous', 'new', 'redo'] });
  const run = await loadRun(deps, requireValue(args, 'out-dir'));
  await checkRerun(deps, run);
  const { forcedNew, redo, previous, known, warnings } = await inputsOf(deps, run, args.values);

  const assignment =
    previous === undefined
      ? { fit: new Map<string, string>(), ownerOf: new Map<string, string>() }
      : assign(run, previous, redo, forcedNew);
  const carries = previous === undefined ? [] : carryOf(run, previous, redo, assignment);
  const carriedKeys = new Set(carries.map((item) => item.action.key));
  const redone = new Set([...redo].filter((key) => known.has(key)));
  const keep = (keys: string[] | undefined): string[] | undefined =>
    keys?.filter((key) => carriedKeys.has(key) || redone.has(key));

  const gone = (previous?.actions ?? []).filter(
    (action) => !carriedKeys.has(action.key) && !redone.has(action.key),
  );
  const carried = relinked(carries, keep, new Set(gone.map((action) => action.key)));
  const patch = patchOf(carried);
  const review = reviewOf(carries);

  const fitted = new Set(assignment.fit.keys());
  const unmatchedIds = [...run.pending.keys()].filter((id) => !fitted.has(id));
  const reused = carried.length;
  const toDetail = Math.max(0, run.config.detail_top - reused);
  const clusters = run.candidates.clusters
    .filter((cluster) => unmatchedIds.some((id) => run.pending.get(id)?.cluster === cluster.id))
    .sort((a, b) => a.rank - b.rank);
  const detailClusters = clusters.slice(0, toDetail).map((cluster) => cluster.id);

  const hints = await loadHints(deps, run.dir, run.pending);
  const research = clusters.map((cluster) => {
    const members = unmatchedIds
      .map((id) => run.pending.get(id) as CandidateFinding)
      .filter((member) => member.cluster === cluster.id);
    return researchOf(run, cluster, members, {
      detail: detailClusters.includes(cluster.id),
      hints: hints.byRef,
      reusable: reusableOf(carried, previous, members),
    });
  });

  const previousTotal = (previous?.actions ?? []).reduce(
    (sum, action) => sum + action.findings.length,
    0,
  );
  const keptTotal = carries.reduce((sum, item) => sum + item.entry.kept, 0);
  if (previousTotal > 0 && keptTotal / previousTotal < MIN_OVERLAP) {
    warnings.push(
      `only ${keptTotal} of ${previousTotal} findings of the previous plan are still pending: little can be reused`,
    );
  }

  const file: MatchFile = {
    schema_version: SCHEMA_VERSION,
    previous: previous?.name ?? null,
    warnings,
    budget: { detail_top: run.config.detail_top, reused, to_detail: toDetail },
    forced: { new: [...forcedNew], redo: [...redo] },
    actions: [
      ...carried.map((item) => item.entry),
      ...gone.map((action) => ({
        key: action.key,
        verdict: 'gone' as const,
        kept: 0,
        added: [],
        removed: action.findings.map((ref) => refId(ref)),
        reasons: ['none of its findings is pending any more'],
      })),
    ],
    carried: carried.map((item) => item.action.key),
    new_findings: unmatchedIds,
    pending_patch: patch,
    patched: [],
    review,
    detail_clusters: detailClusters,
    research,
  };
  await writeJson(deps.store, joinPath(run.dir, MATCH_FILE), file);
  await writeJson(deps.store, joinPath(run.dir, ANALYSIS_FILE), {
    schema_version: SCHEMA_VERSION,
    actions: carried.map((item) => item.action),
  });

  const count = (verdict: Verdict): number =>
    file.actions.filter((item) => item.verdict === verdict).length;
  deps.out(
    [
      previous === undefined
        ? 'match: no previous plan given; nothing is reused'
        : `match: previous plan ${previous.name}: ${count('unchanged')} unchanged, ${count('update')} to update, ${count('gone')} gone; ${unmatchedIds.length} new finding(s)`,
      `budget: detail_top ${run.config.detail_top}, ${reused} reused, ${toDetail} to detail${
        detailClusters.length === 0 ? '' : ` (${detailClusters.join(', ')})`
      }`,
      ...patch.map((item) => `patch: ${item.key}: ${item.reasons.join('; ')}`),
      ...review.map((item) => `review: ${item.key}: ${item.reason}`),
      ...warnings.map((warning) => `warning: ${warning}`),
      `details: ${joinPath(run.dir, MATCH_FILE)}`,
      '',
    ].join('\n'),
  );
  return 0;
};

// Called by upsert-action: a saved action is a reviewed one.
export const markPatched = async (
  deps: Deps,
  dir: string,
  keys: readonly string[],
): Promise<void> => {
  const file = await readMatch(deps, dir);
  if (file === undefined) return;
  const done = file.pending_patch.filter((item) => keys.includes(item.key));
  if (done.length === 0) return;
  await writeJson(deps.store, joinPath(dir, MATCH_FILE), {
    ...file,
    pending_patch: file.pending_patch.filter((item) => !keys.includes(item.key)),
    patched: [...file.patched, ...done.map((item) => item.key)],
  });
};

// Called by check: the carried actions whose text nobody reviewed yet.
export const patchErrors = async (deps: Deps, dir: string): Promise<string[]> => {
  const file = await readMatch(deps, dir);
  return (file?.pending_patch ?? []).map(
    (item) =>
      `${item.key}: its findings changed since the previous plan (${item.reasons.join('; ')}); review its text and send it with upsert-action`,
  );
};
