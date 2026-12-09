import type { Deps } from '../../app/ports';
import { ExitError } from '../../shared/errors';
import { httpConnector } from '../connectors/http/http';
import { filesConnector } from '../connectors/local-fs/files';
import { processConnector } from '../connectors/process/process';

export const defaultDeps = (): Deps => ({
  files: filesConnector,
  http: httpConnector,
  proc: processConnector,
  clock: { today: () => new Date().toISOString().slice(0, 10) },
  env: { ...process.env },
  output: {
    out: (text) => process.stdout.write(text),
    err: (text) => process.stderr.write(text),
  },
});

// Runs one command; usage errors exit 2 and every other failure exits 1.
export const runCli = async (
  command: (argv: readonly string[], deps: Deps) => number | Promise<number>,
  argv: readonly string[],
  deps: Deps,
): Promise<number> => {
  try {
    return await command(argv, deps);
  } catch (error) {
    deps.output.err(`Error: ${(error as Error).message}\n`);
    return error instanceof ExitError ? error.code : 1;
  }
};
