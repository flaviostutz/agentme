import { promises as fs } from 'node:fs';
import nodePath from 'node:path';

import type { Store } from '../../../app/ports';
import { readStandardFile, writeStandardFile } from '../../../shared/skill-commons';

const orElse = async <T>(read: () => Promise<T>, fallback: T): Promise<T> => {
  try {
    return await read();
  } catch {
    return fallback;
  }
};

export const localFsStore = (): Store => ({
  readText: async (path) => fs.readFile(path, 'utf8'),
  writeText: async (path, text): Promise<void> => {
    await fs.mkdir(nodePath.dirname(path), { recursive: true });
    await fs.writeFile(path, text, 'utf8');
  },
  exists: async (path) =>
    orElse(async () => {
      await fs.access(path);
      return true;
    }, false),
  isDirectory: async (path) =>
    orElse(async () => {
      const stat = await fs.stat(path);
      return stat.isDirectory();
    }, false),
  listFolders: async (path) =>
    orElse(async () => {
      const entries = await fs.readdir(path, { withFileTypes: true });
      return entries.filter((entry) => entry.isDirectory()).map((entry) => entry.name);
    }, []),
  readStandard: async (path, kind) => readStandardFile(path, kind),
  writeStandard: async (path, file) => writeStandardFile(path, file),
});
