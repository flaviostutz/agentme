import { ACTIONS_FILE, HINTS_FILE, PLACEHOLDER_PREFIX } from '../shared/constants';
import { usageError } from '../shared/errors';
import type { Action, FindingsFile } from '../shared/skill-commons';

import { parseArgs, requireValue } from './args';
import { joinPath, readActionRecords, refId, writeJson } from './files';
import { hintOf, loadHints, withoutHints } from './hints';
import type { Hints } from './hints';
import { readMatch } from './match';
import { isPlaceholder } from './plan';
import type { Command, Deps } from './ports';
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

// A skeleton that was filled in (non-empty title) is the work of the agent: repeating refine never overwrites it.
const isFilled = async (deps: Deps, path: string): Promise<boolean> => {
  if (!(await deps.store.exists(path))) return false;
  try {
    const { title } = JSON.parse(await deps.store.readText(path)) as { title?: unknown };
    return typeof title === 'string' && title.trim() !== '';
  } catch {
    return true;
  }
};

const unique = (values: readonly string[]): string[] => [...new Set(values)];

// What the agent does about the findings without hints: run the hints provider through fetch-hints and repeat refine.
// The provider command comes from the instructions of the provider skill, never from the hints file.
const hintsLines = (
  hints: Hints,
  missing: readonly { producer: string; key: string }[],
  dir: string,
): string[] => {
  if (hints.file === undefined) return [];
  const { provider } = hints.file;
  const refs = unique(missing.map((ref) => refId(ref)));
  return [
    ...hints.warnings.map((warning) => `warning: ${warning}`),
    ...(missing.length === 0
      ? ['hints: every finding has its hints']
      : [
          `hints: ${missing.length} finding(s) have no hints or pending hints: ${refs.join(', ')}`,
          ...(provider === undefined
            ? [`${HINTS_FILE} declares no provider: fetch them another way or go on without them.`]
            : [
                `provider (${provider.skill}): fetch-hints --out-dir ${dir} --provider "<fetch command in the instructions of ${provider.skill}>" --keys ${refs.join(',')}`,
                'Run it for those keys, then repeat refine: it refreshes the .context.json files and keeps the skeletons you filled in. Refine never waits for hints.',
              ]),
        ]),
  ];
};

// Prepares the resume of "listed only" actions: the findings of each one with their full records
// and hints, and an empty action to fill in and send through upsert-action.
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
  const hints = await loadHints(deps, run.dir, run.pending);
  const match = await readMatch(deps, run.dir);

  const sources = new Map<string, FindingsFile>();
  for (const item of run.candidates.findings_files) {
    sources.set(
      item.producer,
      (await deps.store.readStandard(item.path, 'findings')) as FindingsFile,
    );
  }
  const lines: string[] = [];
  const missing: { producer: string; key: string }[] = [];
  for (const action of selected) {
    const key = action.key.startsWith(PLACEHOLDER_PREFIX)
      ? action.key.slice(PLACEHOLDER_PREFIX.length)
      : action.key;
    const records = action.findings.map((ref) => ({
      producer: ref.producer,
      record: sources.get(ref.producer)?.records.find((record) => record.key === ref.key) ?? null,
    }));
    const base = joinPath(run.dir, '.work', 'refine', key);
    missing.push(...withoutHints(hints, action.findings));
    const research = match?.research.find(
      (item) => key === item.cluster || key.startsWith(`${item.cluster}-p`),
    );
    await writeJson(deps.store, `${base}.context.json`, {
      action_key: action.key,
      title: action.title,
      ...(research === undefined ? {} : { research_facts: research }),
      candidates: run.candidates.pending.filter((item) =>
        action.findings.some((ref) => refId(ref) === refId(item)),
      ),
      findings: records,
      ...(hints.file === undefined
        ? {}
        : {
            hints: action.findings.map((ref) => ({
              producer: ref.producer,
              key: ref.key,
              hint:
                hintOf(
                  hints.byRef,
                  run.pending.get(refId(ref)) ?? ref,
                  run.config.sensitive_types,
                ) ?? null,
            })),
          }),
    });
    const kept = await isFilled(deps, `${base}.action.json`);
    if (!kept) {
      await writeJson(deps.store, `${base}.action.json`, {
        key,
        title: '',
        kind: '',
        findings: action.findings,
        complexity: '',
        complexity_confidence: '',
        complexity_reasoning: '',
        grounding: { level: 'needs_research', reasoning: '' },
        context_map: {
          component: '',
          architecture: '',
          references: [],
          teams: [],
          processes: [],
          verified_against: [],
        },
        executive_summary: '',
        description: '',
      });
    }
    lines.push(
      `- ${action.title}: ${action.findings.length} finding(s)`,
      `  context: ${base}.context.json`,
      `  skeleton: ${base}.action.json${kept ? ' (kept: already filled in)' : ''}`,
    );
  }
  deps.out(
    [
      `refine: ${selected.length} action(s) prepared`,
      ...lines,
      ...hintsLines(hints, missing, run.dir),
      'Next: ground each one (phase 2), fill the skeleton, upsert-action --file <skeleton>, then build again with the same --previous.',
      '',
    ].join('\n'),
  );
  return 0;
};
