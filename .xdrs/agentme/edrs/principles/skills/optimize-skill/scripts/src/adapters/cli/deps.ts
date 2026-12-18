import { createReadStream } from 'node:fs';
import { readdir, readFile, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { createInterface } from 'node:readline';

import type { Deps } from '../../app/ports';
import { ExitError } from '../../shared/errors';

const IGNORED = new Set(['node_modules', '.cache', 'dist', '.git']);

const walk = async (root: string, rel: string): Promise<string[]> => {
  const entries = await readdir(`${root}/${rel}`, { withFileTypes: true });
  const nested = await Promise.all(
    entries
      .filter((e) => !IGNORED.has(e.name))
      .map(async (e) => (e.isDirectory() ? walk(root, `${rel}${e.name}/`) : [`${rel}${e.name}`])),
  );
  return nested.flat();
};

export const defaultDeps = (): Deps => ({
  cwd: process.cwd(),
  home: homedir(),
  output: {
    out: (text) => void process.stdout.write(text),
    err: (text) => void process.stderr.write(text),
  },
  fs: {
    readText: async (path) => readFile(path, 'utf8'),
    lines: (path) =>
      createInterface({ input: createReadStream(path, 'utf8'), crlfDelay: Infinity }),
    exists: async (path): Promise<boolean> => {
      try {
        await stat(path);
        return true;
      } catch {
        return false;
      }
    },
    listFiles: async (dir) => walk(dir, ''),
    newestJsonl: async (dir): Promise<string | undefined> => {
      const names = await readdir(dir).catch((): string[] => []);
      const files = await Promise.all(
        names
          .filter((n) => n.endsWith('.jsonl'))
          .map(async (n) => {
            const info = await stat(`${dir}/${n}`);
            return { path: `${dir}/${n}`, mtime: info.mtimeMs };
          }),
      );
      return files.sort((a, b) => b.mtime - a.mtime).at(0)?.path;
    },
    newestNamed: async (dir, fileName): Promise<string | undefined> => {
      const names = await readdir(dir).catch((): string[] => []);
      const files = await Promise.all(
        names.map(async (n) => {
          const path = `${dir}/${n}/${fileName}`;
          try {
            const info = await stat(path);
            return info.isFile() ? { path, mtime: info.mtimeMs } : undefined;
          } catch {
            return;
          }
        }),
      );
      return files
        .filter((f): f is { path: string; mtime: number } => f !== undefined)
        .sort((a, b) => b.mtime - a.mtime)
        .at(0)?.path;
    },
  },
});

export const runCli = async (
  run: (argv: readonly string[], deps: Deps) => Promise<number>,
  argv: readonly string[],
  deps: Deps,
): Promise<number> => {
  try {
    return await run(argv, deps);
  } catch (error) {
    deps.output.err(`${error instanceof Error ? error.message : String(error)}\n`);
    return error instanceof ExitError ? error.code : 1;
  }
};
