// Runs the pinned static SkillSpector scan through uvx. The caller injects the runner, so tests
// never start a process.
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

import { OSV_DB_ENV, SKILLSPECTOR_PYTHON, SKILLSPECTOR_VERSION } from '../../../shared/constants';
import { type SpawnError, spawnFailure } from '../../../shared/skill-commons';

// The launcher is not installed; the run halts with the install directions of the skill.
export class ToolMissingError extends Error {
  name = 'ToolMissingError';
}

export type RunResult = { readonly code: number; readonly stderr: string };

export type Runner = (
  bin: string,
  args: readonly string[],
  env: NodeJS.ProcessEnv,
) => Promise<RunResult>;

export type ScanRequest = {
  readonly skillDir: string;
  readonly outputFile: string;
  readonly baselineFile?: string;
  readonly osvDb?: string;
};

export const scanArgs = (request: ScanRequest): string[] => [
  '--system-certs',
  '--python',
  SKILLSPECTOR_PYTHON,
  `skillspector==${SKILLSPECTOR_VERSION}`,
  'scan',
  request.skillDir,
  '--no-llm',
  '--format',
  'json',
  '--output',
  request.outputFile,
  ...(request.baselineFile === undefined ? [] : ['--baseline', request.baselineFile]),
];

const execFileAsync = promisify(execFile);

export const nodeRunner: Runner = async (bin, args, env) => {
  try {
    const { stderr } = await execFileAsync(bin, [...args], { env, maxBuffer: 16 * 1024 * 1024 });
    return { code: 0, stderr };
  } catch (error) {
    const failure = error as SpawnError;
    if (typeof failure.code === 'number')
      return { code: failure.code, stderr: failure.stderr ?? '' };
    const mapped = spawnFailure(bin, failure);
    throw failure.code === 'ENOENT' ? new ToolMissingError(mapped.message) : mapped;
  }
};

export const runScan = async (
  runner: Runner,
  request: ScanRequest,
  baseEnv: NodeJS.ProcessEnv,
): Promise<RunResult> =>
  runner('uvx', scanArgs(request), {
    ...baseEnv,
    ...(request.osvDb === undefined ? {} : { [OSV_DB_ENV]: request.osvDb }),
  });
