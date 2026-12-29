import { promises as fs } from 'node:fs';
import os from 'node:os';
import nodePath from 'node:path';

import { findingsFile } from '../../app/standard-fixtures_mock';

import {
  isStandardFileError,
  parseStandardFile,
  readStandardFile,
  writeStandardFile,
} from './standard-files';

describe('standard files', () => {
  it('writes, reads back and validates a file (acceptance)', async () => {
    const dir = await fs.mkdtemp(nodePath.join(os.tmpdir(), 'std-'));
    const path = nodePath.join(dir, 'sub', 'findings.json');
    await writeStandardFile(path, findingsFile());
    const read = await readStandardFile(path, 'findings');
    expect(read.records).toHaveLength(2);
    await fs.rm(dir, { recursive: true });
  });

  it('throws an error that names the file and the attribute', () => {
    const text = JSON.stringify({ ...findingsFile(), field_meta: {} });
    try {
      parseStandardFile(text, 'x/findings.json');
      throw new Error('should have failed');
    } catch (error) {
      expect(isStandardFileError(error)).toBe(true);
      expect((error as Error).message).toContain('x/findings.json: record f1: attribute severity');
    }
  });

  it('reports invalid JSON and a refused write', async () => {
    expect(() => parseStandardFile('{', 'bad.json')).toThrow(/bad\.json: is not valid JSON/);
    await expect(
      writeStandardFile('/never/written.json', { ...findingsFile(), schema_version: 9 }),
    ).rejects.toThrow(/schema_version/);
    expect(isStandardFileError(new Error('x'))).toBe(false);
  });
});
