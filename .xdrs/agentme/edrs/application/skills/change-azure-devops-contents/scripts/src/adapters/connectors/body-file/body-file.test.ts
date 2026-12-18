import { existsSync, readFileSync } from 'node:fs';

import { bodyFileConnector } from './body-file';

describe('bodyFileConnector', () => {
  it('exposes the content as a file and removes it afterwards, even on failure', async () => {
    let seen = '';
    const content = await bodyFileConnector.withFile('{"a":1}', async (file) => {
      seen = file;
      return readFileSync(file, 'utf8');
    });
    expect(content).toBe('{"a":1}');
    expect(existsSync(seen)).toBe(false);
    await expect(
      bodyFileConnector.withFile('x', async (file) => {
        seen = file;
        throw new Error('boom');
      }),
    ).rejects.toThrow('boom');
    expect(existsSync(seen)).toBe(false);
  });
});
