// File helpers of the skill: reading optional files, writing run outputs and finding skills.
import { promises as fs } from 'node:fs';
import path from 'node:path';

import { EXCLUDED_NAMES } from '../../../shared/constants';

export const readText = async (file: string): Promise<string | undefined> => {
  try {
    return await fs.readFile(file, 'utf8');
  } catch (error) {
    if ((error as { code?: string }).code === 'ENOENT') return undefined;
    throw error;
  }
};

export const writeText = async (file: string, content: string): Promise<void> => {
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, content, 'utf8');
};

export const isDirectory = async (target: string): Promise<boolean> => {
  try {
    const stat = await fs.stat(target);
    return stat.isDirectory();
  } catch {
    return false;
  }
};

const hasSkillFile = async (dir: string): Promise<boolean> =>
  (await readText(path.join(dir, 'SKILL.md'))) !== undefined;

// A folder with a SKILL.md is one skill; otherwise every folder below it that has one is a skill.
export const findSkills = async (root: string): Promise<string[]> => {
  if (await hasSkillFile(root)) return [root];
  const entries = await fs.readdir(root, { withFileTypes: true });
  const nested = await Promise.all(
    entries
      .filter((entry) => entry.isDirectory() && !EXCLUDED_NAMES.includes(entry.name))
      .map(async (entry) => findSkills(path.join(root, entry.name))),
  );
  return nested.flat().sort();
};
