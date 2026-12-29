import type { Deps } from '../../app/ports';
import { ExitError } from '../../shared/errors';
import { isStandardFileError, printHelpIfRequested } from '../../shared/skill-commons';
import { filesConnector } from '../connectors/local-fs/files';

export const defaultDeps = (): Deps => ({
  files: filesConnector,
  output: {
    out: (text) => process.stdout.write(text),
    err: (text) => process.stderr.write(text),
  },
  now: () => new Date().toISOString(),
  cwd: process.cwd(),
});

// Usage errors and invalid standard files exit 2; every other failure exits 1.
export const runCli = async (
  command: (argv: readonly string[], deps: Deps) => Promise<number>,
  usage: string,
  argv: readonly string[],
  deps: Deps,
): Promise<number> => {
  try {
    if (printHelpIfRequested(argv, usage, deps.output)) return 0;
    return await command(argv, deps);
  } catch (error) {
    deps.output.err(`Error: ${(error as Error).message}\n`);
    if (error instanceof ExitError) return error.code;
    return isStandardFileError(error) ? 2 : 1;
  }
};
