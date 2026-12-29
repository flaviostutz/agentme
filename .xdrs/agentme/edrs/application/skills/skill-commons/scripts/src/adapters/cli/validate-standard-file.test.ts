import { promises as fs } from 'node:fs';
import os from 'node:os';
import nodePath from 'node:path';

import { findingsFile } from '../../app/standard-fixtures_mock';

import { run } from './validate-standard-file';

const capture = (): { out: string[]; err: string[]; io: Parameters<typeof run>[1] } => {
  const out: string[] = [];
  const err: string[] = [];
  return { out, err, io: { out: (t) => out.push(t), err: (t) => err.push(t) } };
};

describe('validate-standard-file', () => {
  it('exits 0 for valid files and 2 naming the problem for invalid ones (acceptance)', async () => {
    const dir = await fs.mkdtemp(nodePath.join(os.tmpdir(), 'val-'));
    const good = nodePath.join(dir, 'good.json');
    const bad = nodePath.join(dir, 'bad.json');
    const broken = nodePath.join(dir, 'broken.json');
    await fs.writeFile(good, JSON.stringify(findingsFile()));
    await fs.writeFile(bad, JSON.stringify({ ...findingsFile(), field_meta: {} }));
    await fs.writeFile(broken, '{');

    const ok = capture();
    expect(await run([good, '--kind', 'findings'], ok.io)).toBe(0);
    expect(ok.out.join('')).toContain('1 file(s) valid');

    const ko = capture();
    expect(await run([good, bad, broken, nodePath.join(dir, 'missing.json')], ko.io)).toBe(2);
    const text = ko.err.join('');
    expect(text).toContain('record f1: attribute severity');
    expect(text).toContain('is not valid JSON');
    expect(text).toContain('cannot be read');
    await fs.rm(dir, { recursive: true });
  });

  it('rejects a bad --kind, a missing file argument and prints the help', async () => {
    const a = capture();
    expect(await run(['x.json', '--kind', 'nope'], a.io)).toBe(1);
    const b = capture();
    expect(await run([], b.io)).toBe(1);
    const c = capture();
    expect(await run(['--help'], c.io)).toBe(0);
    expect(c.out.join('')).toContain('validate-standard-file.ts');
  });
});
