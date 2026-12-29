import nodePath from 'node:path';

import { usageError } from '../shared/errors';
import type { Action } from '../shared/skill-commons';

import type { Store } from './ports';

export const joinPath = (...parts: string[]): string => nodePath.join(...parts);
export const resolvePath = (cwd: string, path: string): string => nodePath.resolve(cwd, path);

export const readJson = async <T>(store: Store, path: string): Promise<T> => {
  if (!(await store.exists(path))) throw usageError(`${path} does not exist`);
  try {
    return JSON.parse(await store.readText(path)) as T;
  } catch {
    throw usageError(`${path} is not valid JSON`);
  }
};

export const writeJson = async (store: Store, path: string, value: unknown): Promise<void> =>
  store.writeText(path, `${JSON.stringify(value, null, 2)}\n`);

export const readActionRecords = async (store: Store, path: string): Promise<Action[]> => {
  const file = await store.readStandard(path, 'actions');
  return file.records as Action[];
};

export const refId = (ref: { producer: string; key: string }): string =>
  `${ref.producer}:${ref.key}`;

// The folder of a run, which every command after `candidates` takes as --out-dir.
export const runDirOf = async (store: Store, cwd: string, outDir: string): Promise<string> => {
  const dir = resolvePath(cwd, outDir);
  if (!(await store.exists(dir))) throw usageError(`run folder ${dir} does not exist`);
  return dir;
};
