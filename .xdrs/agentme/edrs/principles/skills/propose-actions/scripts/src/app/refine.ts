import { ACTIONS_FILE, PLACEHOLDER_PREFIX } from '../shared/constants';
import { usageError } from '../shared/errors';
import type { Action, FindingsFile } from '../shared/skill-commons';

import { parseArgs, requireValue } from './args';
import { joinPath, readActionRecords, refId, writeJson } from './files';
import { isPlaceholder } from './plan';
import type { Command } from './ports';
import { loadRun } from './run';

const selectionOf = (
  placeholders: readonly Action[],
  all: readonly Action[],
  values: Record<string, string>,
): Action[] => {
  const given = ['rows', 'keys', 'next'].filter((name) => values[name] !== undefined);
  if (given.length !== 1)
    throw usageError('give exactly one of --rows <positions>, --keys <keys>, --next <n>');
  if (values.next !== undefined) {
    const count = Number(values.next);
    if (!Number.isInteger(count) || count < 1) throw usageError('--next must be an integer >= 1');
    return placeholders.slice(0, count);
  }
  const wanted = (values.rows ?? values.keys).split(',').map((item) => item.trim());
  return wanted.map((item) => {
    const action =
      values.rows === undefined ? all.find((a) => a.key === item) : all[Number(item) - 1];
    if (action === undefined) throw usageError(`${item}: no such action in the plan`);
    if (!isPlaceholder(action))
      throw usageError(`${action.key}: already detailed, nothing to refine`);
    return action;
  });
};

// Prepares the resume of "listed only" actions: the findings of each one with their full records,
// and an empty action to fill in and send through upsert-action.
export const runRefine: Command = async (argv, deps) => {
  const args = parseArgs(argv, { values: ['out-dir', 'rows', 'keys', 'next'] });
  const run = await loadRun(deps, requireValue(args, 'out-dir'));
  const plan = joinPath(run.dir, ACTIONS_FILE);
  if (!(await deps.store.exists(plan))) throw usageError(`${plan} does not exist: run build first`);
  const all = await readActionRecords(deps.store, plan);
  const selected = selectionOf(all.filter(isPlaceholder), all, args.values);
  if (selected.length === 0) {
    deps.out('nothing to refine: every action is detailed\n');
    return 0;
  }

  const sources = new Map<string, FindingsFile>();
  for (const item of run.candidates.findings_files) {
    sources.set(
      item.producer,
      (await deps.store.readStandard(item.path, 'findings')) as FindingsFile,
    );
  }
  const lines: string[] = [];
  for (const action of selected) {
    const key = action.key.startsWith(PLACEHOLDER_PREFIX)
      ? action.key.slice(PLACEHOLDER_PREFIX.length)
      : action.key;
    const records = action.findings.map((ref) => ({
      producer: ref.producer,
      record: sources.get(ref.producer)?.records.find((record) => record.key === ref.key) ?? null,
    }));
    const base = joinPath(run.dir, '.work', 'refine', key);
    await writeJson(deps.store, `${base}.context.json`, {
      action_key: action.key,
      title: action.title,
      candidates: run.candidates.pending.filter((item) =>
        action.findings.some((ref) => refId(ref) === refId(item)),
      ),
      findings: records,
    });
    await writeJson(deps.store, `${base}.action.json`, {
      key,
      title: '',
      kind: '',
      findings: action.findings,
      grounding: { level: 'needs_research', reasoning: '' },
      executive_summary: '',
      description: '',
    });
    lines.push(
      `- ${action.title}: ${action.findings.length} finding(s)`,
      `  context: ${base}.context.json`,
      `  skeleton: ${base}.action.json`,
    );
  }
  deps.out(
    [
      `refine: ${selected.length} action(s) prepared`,
      ...lines,
      'Next: ground each one (phase 2), fill the skeleton, upsert-action --file <skeleton>, then build again with the same --previous.',
      '',
    ].join('\n'),
  );
  return 0;
};
