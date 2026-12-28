import { ANALYSIS_FILE } from '../shared/constants';
import { usageError } from '../shared/errors';
import type { Action } from '../shared/skill-commons';

import { parseArgs, requireValue } from './args';
import { joinPath, readJson, resolvePath, writeJson } from './files';
import { markPatched } from './match';
import type { Command } from './ports';
import { loadRun } from './run';
import { validateAction, wordsIn } from './validate-action';
import { citedPaths } from './validate-sources';

type Batch = { executive_summary?: unknown; actions: unknown[] };

const batchOf = (raw: unknown): Batch => {
  if (Array.isArray(raw)) return { actions: raw };
  if (typeof raw === 'object' && raw !== null) {
    const record = raw as Record<string, unknown>;
    if (Array.isArray(record.actions)) {
      return { executive_summary: record.executive_summary, actions: record.actions };
    }
    if ('key' in record) return { actions: [raw] };
  }
  throw usageError(
    '--file must hold one action, an array of actions or { executive_summary, actions }',
  );
};

// Inserts or updates actions of the work-in-progress plan, all or nothing (exit 2 with the errors).
export const runUpsert: Command = async (argv, deps) => {
  const args = parseArgs(argv, { values: ['out-dir', 'file'] });
  const run = await loadRun(deps, requireValue(args, 'out-dir'));
  const batch = batchOf(
    await readJson<unknown>(deps.store, resolvePath(deps.cwd, requireValue(args, 'file'))),
  );
  const keys = batch.actions.map((action) => (action as { key?: unknown } | null)?.key);
  const batchKeys = new Set(keys.filter((key): key is string => typeof key === 'string'));
  const others = run.analysis.actions.filter((action) => !batchKeys.has(action.key));

  const duplicated = keys.filter(
    (key, index) => typeof key === 'string' && keys.indexOf(key) !== index,
  );
  const cited = [
    ...new Set(
      batch.actions.flatMap((action) =>
        typeof action === 'object' && action !== null
          ? citedPaths(action as Record<string, unknown>)
          : [],
      ),
    ),
  ];
  const checked = await Promise.all(
    cited.map(async (path) => ({
      path,
      found: await deps.store.exists(resolvePath(deps.cwd, path)),
    })),
  );
  const existing = new Set(checked.filter((item) => item.found).map((item) => item.path));
  const errors = [
    ...duplicated.map((key) => `${String(key)}: the key appears twice in the batch`),
    ...batch.actions.flatMap((action, index) => {
      const own = batch.actions.filter((other) => other !== action) as Action[];
      return validateAction(action, index, {
        config: run.config,
        pending: run.pending,
        others: [...others, ...own.filter((other) => typeof other?.key === 'string')],
        existing,
      });
    }),
    ...(typeof batch.executive_summary === 'string' &&
    wordsIn(batch.executive_summary) > run.config.word_caps.plan_summary
      ? [
          `executive_summary: ${wordsIn(batch.executive_summary)} words, over the cap of ${run.config.word_caps.plan_summary}`,
        ]
      : []),
  ];
  if (errors.length > 0) {
    throw usageError(
      `REJECTED: nothing was saved\n${errors.map((error) => `- ${error}`).join('\n')}`,
    );
  }

  const incoming = batch.actions as Action[];
  const merged = [
    ...run.analysis.actions.map(
      (action) => incoming.find((item) => item.key === action.key) ?? action,
    ),
    ...incoming.filter((item) => !run.analysis.actions.some((action) => action.key === item.key)),
  ];
  await writeJson(deps.store, joinPath(run.dir, ANALYSIS_FILE), {
    ...run.analysis,
    ...(typeof batch.executive_summary === 'string'
      ? { executive_summary: batch.executive_summary }
      : {}),
    actions: merged,
  });
  await markPatched(
    deps,
    run.dir,
    incoming.map((item) => item.key),
  );
  const covered = new Set(
    merged.flatMap((action) => action.findings.map((ref) => `${ref.producer}:${ref.key}`)),
  );
  deps.out(
    `saved: ${incoming.length} action(s), ${merged.length} in the plan; ${run.pending.size - covered.size} pending finding(s) not covered yet\n`,
  );
  return 0;
};
