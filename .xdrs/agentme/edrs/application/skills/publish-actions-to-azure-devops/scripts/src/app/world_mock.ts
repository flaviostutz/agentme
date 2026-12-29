import { readFileSync, writeFileSync } from 'node:fs';
import nodePath from 'node:path';

import {
  parseStandardFile,
  standardFileError,
  validateStandardFile,
} from '../shared/skill-commons';

import type { Deps, Files } from './ports';

export const NOW = '2026-05-02T09:00:00.000Z';

const FIXTURES = nodePath.resolve(__dirname, '../../fixtures');

export const fixture = (name: string): string =>
  readFileSync(nodePath.join(FIXTURES, name), 'utf8');

// Compares with fixtures/golden/<name>; run the tests with UPDATE_GOLDEN=1 to rewrite the files.
export const goldenOf = (name: string, actual: string): string => {
  const path = nodePath.join(FIXTURES, 'golden', name);
  if (process.env.UPDATE_GOLDEN === '1') writeFileSync(path, actual, 'utf8');
  return readFileSync(path, 'utf8');
};

export type World = {
  deps: Deps;
  files: Map<string, string>;
  stdout: string[];
  stderr: string[];
};

export const createWorld = (seed: Record<string, string> = {}): World => {
  const files = new Map(Object.entries(seed));
  const stdout: string[] = [];
  const stderr: string[] = [];
  const read = (path: string): string => {
    const text = files.get(path);
    if (text === undefined) throw new Error(`ENOENT: no such file ${path}`);
    return text;
  };
  const filesPort: Files = {
    readText: async (path) => read(path),
    writeText: async (path, text) => {
      files.set(path, text);
    },
    readStandard: async (path, kind) => parseStandardFile(read(path), path, kind),
    writeStandard: async (path, file) => {
      const result = validateStandardFile(structuredClone(file), path, file.kind);
      if (!result.ok) throw standardFileError(result.issues, result.halt);
      files.set(path, `${JSON.stringify(file, null, 2)}\n`);
    },
  };
  return {
    files,
    stdout,
    stderr,
    deps: {
      files: filesPort,
      output: { out: (text) => stdout.push(text), err: (text) => stderr.push(text) },
      now: () => NOW,
      cwd: '/w',
    },
  };
};

export const jsonAt = <T = unknown>(world: World, path: string): T => {
  const text = world.files.get(path);
  if (text === undefined) throw new Error(`missing file ${path}`);
  return JSON.parse(text) as T;
};
