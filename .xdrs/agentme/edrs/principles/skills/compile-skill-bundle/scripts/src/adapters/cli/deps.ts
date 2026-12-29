import { runCompileSkillBundle } from '../../app/commands';
import type { Deps } from '../../app/ports';
import { ExitError } from '../../shared/errors';
import { fsConnector } from '../connectors/fs';
import { runConnector } from '../connectors/run';

export const defaultDeps = (): Deps => ({
  fs: fsConnector,
  run: runConnector,
  output: {
    out: (text) => process.stdout.write(text),
    err: (text) => process.stderr.write(text),
  },
  now: () => new Date(),
  cwd: process.cwd(),
});

// Runs one command; usage errors exit 2 and every other failure exits 1.
export const runCli = (argv: readonly string[], deps: Deps): number => {
  try {
    return runCompileSkillBundle(argv, deps);
  } catch (error) {
    deps.output.err(`Error: ${(error as Error).message.trim()}\n`);
    return error instanceof ExitError ? error.code : 1;
  }
};
