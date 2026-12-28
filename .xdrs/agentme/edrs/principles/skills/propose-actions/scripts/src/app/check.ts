import { ACTIONS_FILE } from '../shared/constants';
import { usageError } from '../shared/errors';
import { isStandardFileError } from '../shared/skill-commons';
import type { Action } from '../shared/skill-commons';

import { parseArgs, requireValue } from './args';
import { joinPath, readActionRecords, resolvePath } from './files';
import { coverageErrors, coverageOf, dependencyErrors, requestErrors, teamErrors } from './plan';
import { patchErrors } from './match';
import type { Command } from './ports';
import { loadRun } from './run';

// Exit 0 when the plan is valid and covers every pending finding exactly once; exit 2 otherwise.
export const runCheck: Command = async (argv, deps) => {
  const args = parseArgs(argv, { values: ['out-dir', 'actions'] });
  const run = await loadRun(deps, requireValue(args, 'out-dir'));
  const path =
    args.values.actions === undefined
      ? joinPath(run.dir, ACTIONS_FILE)
      : resolvePath(deps.cwd, args.values.actions);
  if (!(await deps.store.exists(path))) throw usageError(`${path} does not exist: run build first`);
  let actions: Action[];
  try {
    actions = await readActionRecords(deps.store, path);
  } catch (error) {
    if (isStandardFileError(error))
      throw usageError(`${error.halt ? 'HALT: ' : ''}${error.message}`);
    throw error;
  }
  const errors = [
    ...coverageErrors(coverageOf(run.pending, actions)),
    ...dependencyErrors(actions),
    ...teamErrors(actions, run.pending),
    ...requestErrors(actions),
    ...(await patchErrors(deps, run.dir)),
  ];
  if (errors.length > 0) {
    throw usageError(`CHECK FAILED\n${errors.map((error) => `- ${error}`).join('\n')}`);
  }
  deps.out(
    `ok: ${actions.length} action(s) cover ${run.pending.size} pending finding(s), each exactly once\n`,
  );
  return 0;
};
