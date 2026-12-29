import { promises as fs } from 'node:fs';
import nodePath from 'node:path';

import { run } from './validate-standard-file';

const FIXTURES = nodePath.join(__dirname, '../../../fixtures');

const validate = async (path: string): Promise<{ code: number; err: string }> => {
  const err: string[] = [];
  const code = await run([path], { out: () => 0, err: (text) => err.push(text) });
  return { code, err: err.join('') };
};

describe('fixtures of the standard', () => {
  it('accepts every valid fixture (acceptance)', async () => {
    const names = await fs.readdir(nodePath.join(FIXTURES, 'valid'));
    expect(names.sort()).toEqual([
      'action-hints.json',
      'actions.json',
      'findings.json',
      'published.json',
    ]);
    const results = await Promise.all(
      names.map(async (name) => validate(nodePath.join(FIXTURES, 'valid', name))),
    );
    expect(results.map((result) => result.code)).toEqual([0, 0, 0, 0]);
  });

  it.each([
    ['missing-field-meta.json', 'attribute severity: is not explained by field_meta'],
    ['wrong-version.json', 'schema_version'],
    ['bad-severity.json', 'record F-1: attribute severity: must be one of critical'],
    ['action-without-findings.json', 'record A-1: attribute findings'],
    ['duplicate-key.json', 'record F-1: attribute key: is used by another record'],
  ])('rejects %s naming file, record and attribute (acceptance)', async (name, expected) => {
    const result = await validate(nodePath.join(FIXTURES, 'invalid', name));
    expect(result.code).toBe(2);
    expect(result.err).toContain(name);
    expect(result.err).toContain(expected);
  });
});
