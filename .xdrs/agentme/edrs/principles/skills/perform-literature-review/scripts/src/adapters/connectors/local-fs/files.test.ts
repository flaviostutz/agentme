import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { filesConnector } from './files';

describe('filesConnector', () => {
  it('writes, reads, checks and removes files', () => {
    const dir = path.join(mkdtempSync(path.join(tmpdir(), 'plr-')), 'a', 'b');
    filesConnector.mkdirp(dir);
    const file = path.join(dir, 'x.txt');
    filesConnector.write(file, 'hello');
    expect(filesConnector.exists(file)).toBe(true);
    expect(filesConnector.read(file)).toBe('hello');
    filesConnector.remove(file);
    expect(filesConnector.exists(file)).toBe(false);
  });
});
