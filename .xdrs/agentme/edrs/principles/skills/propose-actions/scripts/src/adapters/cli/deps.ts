import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

import type { Command, Deps, RunResult } from '../../app/ports';
import { ExitError } from '../../shared/errors';
import { printHelpIfRequested } from '../../shared/skill-commons';
import { localFsStore } from '../connectors/local-fs/store';

const MAX_OUTPUT = 20 * 1024 * 1024;

const execFileAsync = promisify(execFile);

// A program that fails or is missing is a result with its exit code, never a thrown error.
export const runProgram = async (
  program: string,
  args: string[],
  cwd: string,
  timeoutMs: number,
): Promise<RunResult> => {
  try {
    const { stdout, stderr } = await execFileAsync(program, args, {
      cwd,
      timeout: timeoutMs,
      maxBuffer: MAX_OUTPUT,
    });
    return { code: 0, stdout, stderr };
  } catch (error) {
    const failure = error as { code?: unknown; stdout?: string; stderr?: string; message: string };
    return {
      code: typeof failure.code === 'number' ? failure.code : 1,
      stdout: failure.stdout ?? '',
      stderr: failure.stderr || failure.message,
    };
  }
};

export const defaultDeps = (): Deps => ({
  store: localFsStore(),
  run: runProgram,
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
