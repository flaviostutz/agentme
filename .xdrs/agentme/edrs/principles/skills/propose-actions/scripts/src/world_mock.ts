import { readFileSync } from 'node:fs';
import nodePath from 'node:path';

import { runCli } from './adapters/cli/deps';
import { runCandidates } from './app/candidates';
import type { Command, Deps, RunResult, Store } from './app/ports';
import { parseStandardFile } from './shared/skill-commons';

export const FIXTURES = nodePath.resolve(__dirname, '../fixtures');

export const fixture = (name: string): string =>
  readFileSync(nodePath.join(FIXTURES, name), 'utf8');

export type World = {
  files: Map<string, string>;
  deps: Deps;
  out: string[];
  err: string[];
  // The programs started through `deps.run`, with their arguments.
  runs: { program: string; args: string[] }[];
  // Answers the programs; by default every program prints `{}`.
  answer: { current: (args: string[]) => RunResult };
  text: (path: string) => string;
  json: <T>(path: string) => T;
};

// An in-memory Store, so the commands are tested without a disk.
export const makeWorld = (
  initial: Record<string, string> = {},
  now = '2026-05-04T10:00:00Z',
): World => {
  const files = new Map(Object.entries(initial));
  const prefixed = (path: string): string[] =>
    [...files.keys()].filter((key) => key.startsWith(`${path}/`));
  const store: Store = {
    readText: async (path) => {
      const text = files.get(path);
      if (text === undefined) throw new Error(`ENOENT ${path}`);
      return text;
    },
    writeText: async (path, text) => {
      files.set(path, text);
    },
    exists: async (path) => files.has(path) || prefixed(path).length > 0,
    isDirectory: async (path) => !files.has(path) && prefixed(path).length > 0,
    listFolders: async (path) => [
      ...new Set(prefixed(path).map((key) => key.slice(path.length + 1).split('/')[0])),
    ],
    readStandard: async (path, kind) => {
      const text = files.get(path);
      if (text === undefined) throw new Error(`ENOENT ${path}`);
      return parseStandardFile(text, path, kind);
    },
    writeStandard: async (path, file) => {
      parseStandardFile(JSON.stringify(file), path, file.kind);
      files.set(path, `${JSON.stringify(file, null, 2)}\n`);
    },
  };
  const out: string[] = [];
  const err: string[] = [];
  const runs: World['runs'] = [];
  const answer: World['answer'] = { current: () => ({ code: 0, stdout: '{}', stderr: '' }) };
  return {
    files,
    out,
    err,
    runs,
    answer,
    deps: {
      store,
      run: async (program, args) => {
        runs.push({ program, args });
        return answer.current(args);
      },
      cwd: '/w',
      now: () => new Date(now),
      out: (text) => out.push(text),
      err: (text) => err.push(text),
    },
    text: (path) => {
      const text = files.get(path);
      if (text === undefined) throw new Error(`missing ${path}`);
      return text;
    },
    json: <T>(path: string): T => JSON.parse(files.get(path) ?? 'null') as T,
  };
};

export const FINDINGS_A = '/w/in/code-scanner/findings.json';
export const FINDINGS_B = '/w/in/audit-tool/findings.json';
export const RUN = '/w/.tmp/propose-actions/run1';

export const worldWithFindings = (): World =>
  makeWorld({
    [FINDINGS_A]: fixture('code-scanner/findings.json'),
    [FINDINGS_B]: fixture('audit-tool/findings.json'),
    '/w/in/future-tool/findings.json': fixture('future-tool/findings.json'),
    '/w/in/actions-batch.json': fixture('actions-batch.json'),
    '/w/docs/guide.md': '# Guide\n',
  });

export type Result = { code: number; out: string; err: string };

export const exec = async (world: World, command: Command, argv: string[]): Promise<Result> => {
  world.out.length = 0;
  world.err.length = 0;
  const code = await runCli(command, argv, world.deps, 'usage');
  return { code, out: world.out.join(''), err: world.err.join('') };
};

export const DIRS = ['--findings', '/w/in/code-scanner', '--findings', '/w/in/audit-tool'];
export const RUNS = '/w/.tmp/propose-actions';

export const prepare = async (
  world: World,
  extra: string[] = ['--assume-defaults'],
): Promise<void> => {
  const result = await exec(world, runCandidates, [...DIRS, '--run-name', 'run1', ...extra]);
  if (result.code !== 0) throw new Error(`candidates failed: ${result.err}`);
};
