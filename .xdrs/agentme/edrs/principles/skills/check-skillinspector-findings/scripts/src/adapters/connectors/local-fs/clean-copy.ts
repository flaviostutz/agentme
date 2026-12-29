// Copies a skill into a clean temporary folder so the scan never sees dependency folders, caches or
// files that a link points to outside the skill (agentme-edr-policy-022).
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { EXCLUDED_FILE_PATTERN, EXCLUDED_NAMES } from '../../../shared/constants';

export type CleanCopy = {
  readonly dir: string;
  readonly links: readonly string[];
};

const copyTree = async (from: string, to: string, root: string, links: string[]): Promise<void> => {
  await fs.mkdir(to, { recursive: true });
  const entries = await fs.readdir(from, { withFileTypes: true });
  await Promise.all(
    entries
      .filter((entry) => !EXCLUDED_NAMES.includes(entry.name))
      .map(async (entry) => {
        const source = path.join(from, entry.name);
        if (entry.isSymbolicLink()) {
          links.push(path.relative(root, source));
        } else if (entry.isDirectory()) {
          await copyTree(source, path.join(to, entry.name), root, links);
        } else if (entry.isFile() && !EXCLUDED_FILE_PATTERN.test(entry.name)) {
          await fs.copyFile(source, path.join(to, entry.name));
        }
      }),
  );
};

export const makeCleanCopy = async (skillDir: string): Promise<CleanCopy> => {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'check-skillinspector-findings-'));
  const dir = path.join(base, path.basename(skillDir));
  const links: string[] = [];
  await copyTree(skillDir, dir, skillDir, links);
  return { dir, links: links.sort() };
};

export const removeCleanCopy = async (copy: CleanCopy): Promise<void> => {
  await fs.rm(path.dirname(copy.dir), { recursive: true, force: true });
};
