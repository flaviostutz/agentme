import nodePath from 'node:path';

import { HINTS_FILE } from '../shared/constants';
import { usageError } from '../shared/errors';
import { buildStandardFile } from '../shared/skill-commons';
import type { ActionHint, ActionHintsFile } from '../shared/skill-commons';

import { parseArgs, requireValue } from './args';
import { initialHint, parseHintRows, parseHintRules } from './hint-rules';
import { joinPath, refId, resolvePath } from './files';
import type { Command, Deps } from './ports';
import { loadRun } from './run';

export const PREPARE_USAGE =
  'prepare-hints.ts --out-dir <run-dir> --rules <hint-rules.json> --rows <hint-rows.json> --provider-skill <name> --provider-command <template>';

const readInput = async (deps: Deps, path: string, what: string): Promise<string> => {
  const full = resolvePath(deps.cwd, path);
  if (!(await deps.store.exists(full))) throw usageError(`${what} ${full} does not exist`);
  return deps.store.readText(full);
};

// What an earlier fetch already got is kept: a `fetched` hint stays; a failed or pending one is made again.
const earlierHints = async (deps: Deps, path: string): Promise<Map<string, ActionHint>> =>
  (await deps.store.exists(path))
    ? new Map(
        ((await deps.store.readStandard(path, 'action-hints')) as ActionHintsFile).records.map(
          (hint) => [hint.key, hint],
        ),
      )
    : new Map();

// Writes action-hints.json for the pending findings of the run from the rules of each finding type and
// the rows a provider read; the provider is named in the file so that `refine` can tell what to run.
export const runPrepareHints: Command = async (argv, deps) => {
  const args = parseArgs(argv, {
    values: ['out-dir', 'rules', 'rows', 'provider-skill', 'provider-command'],
  });
  const run = await loadRun(deps, requireValue(args, 'out-dir'));
  const rulesPath = requireValue(args, 'rules');
  const rowsPath = requireValue(args, 'rows');
  const skill = requireValue(args, 'provider-skill');
  const rules = parseHintRules(await readInput(deps, rulesPath, 'rules file'), rulesPath);
  const rows = parseHintRows(await readInput(deps, rowsPath, 'rows file'), rowsPath);
  const path = joinPath(run.dir, HINTS_FILE);
  const earlier = await earlierHints(deps, path);
  const sensitive = new Set(run.config.sensitive_types);

  const records = [...run.pending.values()].flatMap((finding) => {
    const ref = refId(finding);
    const fresh = initialHint(
      { ref, title: finding.title },
      finding.type === undefined ? undefined : rules.types[finding.type],
      rows[ref],
      finding.type !== undefined && sensitive.has(finding.type),
    );
    const kept = earlier.get(ref);
    if (kept?.status === 'fetched' && fresh?.status === 'pending') return [kept];
    return fresh === undefined ? [] : [fresh];
  });

  await deps.store.writeStandard(
    path,
    buildStandardFile<ActionHint>({
      kind: 'action-hints',
      generator: skill,
      generatedAt: deps.now().toISOString(),
      scope: { run: nodePath.basename(run.dir) },
      records,
      provider: { skill, command: requireValue(args, 'provider-command') },
    }),
  );
  const pending = records.filter((hint) => hint.status === 'pending').length;
  deps.out(`hints: ${records.length} findings in ${path}, ${pending} to fetch (fetch-hints)\n`);
  return 0;
};
