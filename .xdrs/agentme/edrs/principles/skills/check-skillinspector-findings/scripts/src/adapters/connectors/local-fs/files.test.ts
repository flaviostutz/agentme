import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { findSkills, isDirectory, readText, writeText } from './files';
import { makeCleanCopy, removeCleanCopy } from './clean-copy';

const tmp = async (): Promise<string> => fs.mkdtemp(path.join(os.tmpdir(), 'csq-test-'));

describe('makeCleanCopy', () => {
  it('copies the skill without dependency folders, caches, links and *.test.* files (side-effect / isolation)', async () => {
    const root = await tmp();
    const skill = path.join(root, 'demo');
    await fs.mkdir(path.join(skill, 'scripts', 'node_modules', 'x'), { recursive: true });
    await fs.mkdir(path.join(skill, 'scripts', 'src'), { recursive: true });
    await fs.mkdir(path.join(skill, '.cache'));
    await fs.writeFile(path.join(skill, 'SKILL.md'), 'x');
    await fs.writeFile(path.join(skill, 'SKILL.test.md'), 't');
    await fs.writeFile(path.join(skill, 'scripts', 'src', 'a.ts'), 'a');
    await fs.writeFile(path.join(skill, 'scripts', 'src', 'a.test.ts'), '169.254.169.254');
    await fs.writeFile(path.join(skill, 'scripts', 'src', 'contest.ts'), 'kept');
    await fs.writeFile(path.join(skill, 'scripts', 'node_modules', 'x', 'big.js'), 'b');
    await fs.writeFile(path.join(root, 'outside.txt'), 'outside');
    await fs.symlink(path.join(root, 'outside.txt'), path.join(skill, 'link.txt'));
    const copy = await makeCleanCopy(skill);
    expect(await fs.readdir(copy.dir)).toEqual(['SKILL.md', 'scripts']);
    expect(await fs.readdir(path.join(copy.dir, 'scripts'))).toEqual(['src']);
    const sources = await fs.readdir(path.join(copy.dir, 'scripts', 'src'));
    expect(sources.sort()).toEqual(['a.ts', 'contest.ts']);
    expect(copy.links).toEqual(['link.txt']);
    await removeCleanCopy(copy);
    await expect(fs.stat(copy.dir)).rejects.toThrow();
    expect(await readText(path.join(skill, 'SKILL.md'))).toBe('x');
  });
});

describe('files', () => {
  it('finds one skill, nested skills and ignores dependency folders (edge case)', async () => {
    const root = await tmp();
    await fs.mkdir(path.join(root, 'a'), { recursive: true });
    await fs.mkdir(path.join(root, 'group', 'b'), { recursive: true });
    await fs.mkdir(path.join(root, 'node_modules', 'c'), { recursive: true });
    await Promise.all(
      ['a', 'group/b', 'node_modules/c'].map(async (dir) =>
        fs.writeFile(path.join(root, dir, 'SKILL.md'), 'x'),
      ),
    );
    expect(await findSkills(root)).toEqual([path.join(root, 'a'), path.join(root, 'group', 'b')]);
    expect(await findSkills(path.join(root, 'a'))).toEqual([path.join(root, 'a')]);
  });

  it('reads missing files as undefined and writes into new folders (edge case)', async () => {
    const root = await tmp();
    expect(await readText(path.join(root, 'none'))).toBeUndefined();
    await writeText(path.join(root, 'x', 'y.txt'), 'hi');
    expect(await readText(path.join(root, 'x', 'y.txt'))).toBe('hi');
    expect(await isDirectory(path.join(root, 'x'))).toBe(true);
    expect(await isDirectory(path.join(root, 'none'))).toBe(false);
    await expect(readText(root)).rejects.toThrow();
  });
});
