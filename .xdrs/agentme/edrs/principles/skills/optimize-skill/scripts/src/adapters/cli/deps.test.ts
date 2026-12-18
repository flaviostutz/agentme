import { mkdtemp, mkdir, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { usageError } from '../../shared/errors';

import { defaultDeps, runCli } from './deps';

describe('defaultDeps fs', () => {
  let dir = '';
  beforeAll(async () => {
    dir = await mkdtemp(path.join(tmpdir(), 'optimize-skill-'));
    await mkdir(path.join(dir, 'a/node_modules'), { recursive: true });
    await writeFile(path.join(dir, 'a/file.txt'), 'l1\nl2\n');
    await writeFile(path.join(dir, 'a/node_modules/skip.txt'), 'x');
    await writeFile(path.join(dir, 'old.jsonl'), '{}');
    await writeFile(path.join(dir, 'new.jsonl'), '{}');
    await utimes(path.join(dir, 'old.jsonl'), new Date(2020, 1, 1), new Date(2020, 1, 1));
  });
  afterAll(async () => rm(dir, { recursive: true, force: true }));

  it('reads, streams lines, lists files without ignored folders and finds the newest log (smoke)', async () => {
    const { fs } = defaultDeps();
    expect(await fs.readText(path.join(dir, 'a/file.txt'))).toBe('l1\nl2\n');
    const lines: string[] = [];
    for await (const l of fs.lines(path.join(dir, 'a/file.txt'))) {
      lines.push(l);
    }
    expect(lines).toEqual(['l1', 'l2']);
    expect(await fs.listFiles(path.join(dir, 'a'))).toEqual(['file.txt']);
    expect(await fs.exists(path.join(dir, 'a'))).toBe(true);
    expect(await fs.exists(path.join(dir, 'missing'))).toBe(false);
    expect(await fs.newestJsonl(dir)).toBe(path.join(dir, 'new.jsonl'));
    expect(await fs.newestJsonl(path.join(dir, 'missing'))).toBeUndefined();
    expect(await fs.newestNamed(dir, 'file.txt')).toBe(path.join(dir, 'a/file.txt'));
    expect(await fs.newestNamed(dir, 'none.txt')).toBeUndefined();
    expect(await fs.newestNamed(path.join(dir, 'missing'), 'file.txt')).toBeUndefined();
  });

  it('writes to process streams through the output port (smoke)', () => {
    const out = jest.spyOn(process.stdout, 'write').mockReturnValue(true);
    const err = jest.spyOn(process.stderr, 'write').mockReturnValue(true);
    defaultDeps().output.out('o');
    defaultDeps().output.err('e');
    expect([out.mock.calls[0][0], err.mock.calls[0][0]]).toEqual(['o', 'e']);
    out.mockRestore();
    err.mockRestore();
  });
});

describe('runCli', () => {
  it('maps ExitError to its code and other errors to 1, printing the message (policy/contract compliance)', async () => {
    const err = jest.spyOn(process.stderr, 'write').mockReturnValue(true);
    expect(
      await runCli(
        async () => {
          throw usageError('bad');
        },
        [],
        defaultDeps(),
      ),
    ).toBe(2);
    expect(
      await runCli(
        async () => {
          throw new Error('boom');
        },
        [],
        defaultDeps(),
      ),
    ).toBe(1);
    expect(
      await runCli(
        async () => {
          throw 'str';
        },
        [],
        defaultDeps(),
      ),
    ).toBe(1);
    expect(await runCli(async () => 0, [], defaultDeps())).toBe(0);
    expect(err.mock.calls.map((c) => c[0])).toEqual(['bad\n', 'boom\n', 'str\n']);
    err.mockRestore();
  });
});
