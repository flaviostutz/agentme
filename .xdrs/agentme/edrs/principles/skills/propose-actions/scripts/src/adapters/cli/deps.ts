import type { Command, Deps } from '../../app/ports';
import { ExitError } from '../../shared/errors';
import { printHelpIfRequested } from '../../shared/skill-commons';
import { localFsStore } from '../connectors/local-fs/store';

export const defaultDeps = (): Deps => ({
  store: localFsStore(),
  cwd: process.cwd(),
  now: () => new Date(),
  out: (text) => process.stdout.write(text),
  err: (text) => process.stderr.write(text),
});

// Maps the errors of a command to its exit code (2 invalid input or halt, 3 needs an answer, 1 other).
export const runCli = async (
  command: Command,
  argv: readonly string[],
  deps: Deps,
  usage: string,
): Promise<number> => {
  if (printHelpIfRequested(argv, usage, { out: deps.out })) return 0;
  try {
    return await command(argv, deps);
  } catch (error) {
    if (error instanceof ExitError) {
      deps.err(`${error.message}\n`);
      return error.code;
    }
    deps.err(`ERROR: ${(error as Error).message}\n`);
    return 1;
  }
};
