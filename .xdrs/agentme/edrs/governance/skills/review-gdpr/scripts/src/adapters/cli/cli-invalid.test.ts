import { makeDir, removeDirs } from '../../app/testkit_mock';

import { type Io, run } from './cli';

jest.mock('../../shared/skill-commons', () => {
  const actual = jest.requireActual('../../shared/skill-commons');
  return {
    ...actual,
    writeStandardFile: async () => {
      throw actual.standardFileError(
        [{ file: 'findings.json', key: 'K-1', path: 'severity', message: 'is not valid' }],
        false,
      );
    },
  };
});

afterEach(removeDirs);

it('exits 2 naming file, key and path when the library rejects the findings file', async () => {
  const captured = { out: '', err: '' };
  const io: Io = { out: (text) => (captured.out += text), err: (text) => (captured.err += text) };
  const code = await run(['findings', '--out-id', 'x'], io, makeDir());
  expect(code).toBe(2);
  expect(captured.out).toBe('');
  expect(captured.err).toContain('invalid findings file');
  expect(captured.err).toContain('K-1');
  expect(captured.err).toContain('severity');
});
