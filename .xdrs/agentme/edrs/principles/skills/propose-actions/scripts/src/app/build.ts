import nodePath from 'node:path';

import {
  ACTIONS_FILE,
  CHAT_EXTRA_WORDS,
  CHAT_FILE,
  GENERATOR,
  PRESENT_REMINDER,
  REPORT_FILE,
} from '../shared/constants';
import { usageError } from '../shared/errors';
import { buildStandardFile, CHAT_MAX_WORDS, isStandardFileError } from '../shared/skill-commons';
import type { Action, ActionsFile } from '../shared/skill-commons';

import { parseArgs, requireValue } from './args';
import { dayOf, isIsoDate } from './dates';
import { joinPath, readActionRecords, resolvePath } from './files';
import { hintWarnings, loadHints } from './hints';
import type { Hints } from './hints';
import {
  coverageErrors,
  coverageOf,
  dependencyErrors,
  enrich,
  placeholderFor,
  placeholderParts,
  requestErrors,
  teamErrors,
} from './plan';
import { groupOrder, linkActions, orderPlan } from './plan-links';
import type { Command, Deps } from './ports';
import { loadRun } from './run';
import { compareActions } from './standard-compare';
import { renderActionsChat, renderActionsReport } from './standard-render';
import type { PlanContext, PlanView } from './standard-render';
import type { Run } from './run';
import { validateAction } from './validate-action';

type Previous = { actions: Action[]; name: string; warning?: string };

const readPrevious = async (deps: Deps, path: string): Promise<Previous> => {
  const abs = resolvePath(deps.cwd, path);
  const file = (await deps.store.isDirectory(abs)) ? joinPath(abs, ACTIONS_FILE) : abs;
  if (!(await deps.store.exists(file))) throw usageError(`--previous ${file} does not exist`);
  const name = nodePath.basename(nodePath.dirname(file));
  try {
    return { actions: await readActionRecords(deps.store, file), name };
  } catch (error) {
    if (!isStandardFileError(error)) throw error;
    return {
      actions: [],
      name,
      warning: `previous plan ${file} could not be compared (${error.message.split('\n')[0]}); the changelog is empty`,
    };
  }
};

const detailedActions = (run: Run, errors: string[]): Action[] =>
  run.analysis.actions.map((action, index, all) => {
    errors.push(
      ...validateAction(action, index, {
        config: run.config,
        pending: run.pending,
        others: all.filter((other) => other !== action),
      }),
    );
    return action;
  });

const placeholdersFor = (run: Run, uncovered: readonly string[]): Action[] =>
  run.candidates.clusters.flatMap((cluster) => {
    const members = run.candidates.pending.filter(
      (item) => item.cluster === cluster.id && uncovered.includes(`${item.producer}:${item.key}`),
    );
    const parts = placeholderParts(members, run.config.placeholder_spread_days);
    return parts.map((part, index) =>
      placeholderFor(
        cluster.id,
        cluster.label,
        part,
        run.config.sensitive_types,
        parts.length > 1 ? index + 1 : undefined,
      ),
    );
  });

const maxRowsOf = (value: string | undefined, fallback: number): number => {
  const rows = value === undefined ? fallback : Number(value);
  if (!Number.isInteger(rows) || rows < 1)
    throw usageError('--max-rows (--max-actions) must be an integer >= 1');
  return rows;
};

const viewOf = (value: string | undefined, previous: Previous | undefined): PlanView => {
  if (value === undefined || value === 'full') return 'full';
  if (value !== 'delta') throw usageError('--mode must be full or delta');
  if (previous === undefined || previous.warning !== undefined) {
    throw usageError(
      '--mode delta needs a previous plan that can be compared (--previous <run-dir>); use --mode full',
    );
  }
  return 'delta';
};

const groupsFilter = (
  value: string | undefined,
  known: readonly string[],
): string[] | undefined => {
  if (value === undefined) return undefined;
  const wanted = value
    .split(',')
    .map((name) => name.trim())
    .filter(Boolean);
  const unknown = wanted.filter((name) => !known.includes(name));
  if (unknown.length > 0) {
    throw usageError(
      `--group ${unknown.join(', ')} is not a group of the plan (${known.join(', ')})`,
    );
  }
  return wanted;
};

const planFile = (
  run: Run,
  hints: Hints,
  ordered: Action[],
  resolved: readonly Action[],
  previousWarning: string | undefined,
  generatedAt: string,
): ActionsFile =>
  buildStandardFile({
    kind: 'actions',
    generatedAt,
    generator: GENERATOR,
    required: ['key', 'title', 'findings'],
    records: ordered,
    scope: {
      findings_files: run.candidates.findings_files.map((item) => item.path),
      producers: run.candidates.findings_files.map((item) => item.producer),
      today: run.candidates.today,
      urgency_days: run.config.urgency_days,
      no_longer_pending: run.candidates.not_pending,
    },
    warnings: [
      ...run.candidates.warnings,
      ...(previousWarning === undefined ? [] : [previousWarning]),
      ...hintWarnings(hints),
      ...(resolved.length === 0
        ? []
        : [
            `${resolved.length} action(s) of the previous plan have no counterpart and are listed as no longer pending`,
          ]),
    ],
  });

// Computes what the plan adds to the actions (links, comparison, order) and the context of the renderers.
const assemble = async (
  deps: Deps,
  run: Run,
  hints: Hints,
  all: readonly Action[],
  values: Record<string, string | undefined>,
  maxRows: number,
  now: Date,
): Promise<{ file: ActionsFile; ctx: PlanContext }> => {
  const fallback = run.config.fallback_group;
  const linked = linkActions(
    all.map((action) => enrich(action, run.pending, run.config, run.candidates.today)),
    fallback,
  );
  const previousPath = values.compare ?? values.previous;
  const previous = previousPath === undefined ? undefined : await readPrevious(deps, previousPath);
  const view = viewOf(values.mode, previous);
  const stamp = {
    date: dayOf(now),
    run: nodePath.basename(run.dir),
  };
  const compared =
    previous === undefined ? undefined : compareActions(previous.actions, linked, stamp);
  const groups = groupOrder(run.pending.values(), compared?.actions ?? linked, fallback);
  const ordered = orderPlan(compared?.actions ?? linked, run.pending, groups, fallback);
  const resolved = compared?.resolved ?? [];

  const file = planFile(run, hints, ordered, resolved, previous?.warning, now.toISOString());
  const ctx: PlanContext = {
    file,
    findings: run.pending,
    fallbackGroup: fallback,
    disclaimer: run.config.disclaimer,
    summary: run.analysis.executive_summary,
    comparedWith: previous?.warning === undefined ? previous?.name : undefined,
    resolved,
    dir: run.dir,
    root: deps.cwd,
    view,
    maxActions: maxRows,
    maxWords: CHAT_MAX_WORDS - CHAT_EXTRA_WORDS,
    groups: groupsFilter(values.group, groups),
    sensitiveTypes: run.config.sensitive_types,
    ...(hints.file === undefined ? {} : { hints: hints.byRef }),
  };
  return { file, ctx };
};

export const runBuild: Command = async (argv, deps) => {
  const args = parseArgs(argv, {
    values: ['out-dir', 'previous', 'compare', 'max-rows', 'max-actions', 'mode', 'group', 'today'],
    flags: ['placeholders'],
  });
  const run = await loadRun(deps, requireValue(args, 'out-dir'));
  const { today } = args.values;
  if (today !== undefined && !isIsoDate(today)) throw usageError('--today must be YYYY-MM-DD');
  // --today moves the day of the plan (the date of the changelog and of "Generated"), not its time.
  const now =
    today === undefined ? deps.now() : new Date(`${today}T${deps.now().toISOString().slice(11)}`);
  const hints = await loadHints(deps, run.dir, run.pending);
  const maxRows = maxRowsOf(
    args.values['max-actions'] ?? args.values['max-rows'],
    run.config.max_rows,
  );

  const errors: string[] = [];
  const detailed = detailedActions(run, errors);
  if (errors.length > 0)
    throw usageError(`INVALID ANALYSIS\n${errors.map((error) => `- ${error}`).join('\n')}`);

  const covered = coverageOf(run.pending, detailed);
  const placeholders = args.flags.has('placeholders')
    ? placeholdersFor(run, covered.uncovered)
    : [];
  const all = [...detailed, ...placeholders];
  const problems = [
    ...coverageErrors(coverageOf(run.pending, all)),
    ...dependencyErrors(all),
    ...teamErrors(all, run.pending),
    ...requestErrors(all),
  ];
  if (problems.length > 0) {
    throw usageError(
      `NOT BUILT\n${problems.map((problem) => `- ${problem}`).join('\n')}${
        covered.uncovered.length > 0 && placeholders.length === 0
          ? '\nAdd the missing actions with upsert-action, or build with --placeholders to list them as not detailed.'
          : ''
      }`,
    );
  }

  const { file, ctx } = await assemble(deps, run, hints, all, args.values, maxRows, now);
  const report = renderActionsReport(ctx);
  const chat = renderActionsChat(ctx, report);
  await deps.store.writeStandard(joinPath(run.dir, ACTIONS_FILE), file);
  await deps.store.writeText(joinPath(run.dir, CHAT_FILE), chat);
  await deps.store.writeText(joinPath(run.dir, REPORT_FILE), report);
  deps.out(`${chat}results-path: ${run.dir}/\n`);
  deps.err(PRESENT_REMINDER);
  return 0;
};
