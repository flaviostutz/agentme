import * as fs from 'node:fs';
import path from 'node:path';

import {
  OPT_OUT,
  TODAY,
  applicableHub,
  makeDir,
  removeDirs,
  write,
  writeHub,
} from '../../app/testkit_mock';

import { type Io, run } from './cli';

afterEach(removeDirs);

const invoke = async (
  args: readonly string[],
  cwd: string,
): Promise<{ code: number; out: string; err: string }> => {
  const captured = { out: '', err: '' };
  const io: Io = { out: (text) => (captured.out += text), err: (text) => (captured.err += text) };
  const code = await run(args, io, cwd, new Date(2026, 10, 23, 9, 8, 7));
  return { code, ...captured };
};

describe('usage', () => {
  it.each([
    [[], 'a command is required'],
    [['explode'], 'unknown command: explode'],
    [['check', '--bogus'], 'unknown option for check: --bogus'],
    [['check', 'stray'], 'unknown option for check: stray'],
    [['check', '--dir'], 'option --dir needs a value'],
    [['check', '--dir', '--json'], 'option --dir needs a value'],
    [['check', '--today', '2026-02-30'], '--today must be a valid'],
    [['check', '--dir', 'does-not-exist'], '--dir is not a directory'],
    [['discover', '--today', TODAY], 'unknown option for discover: --today'],
    [['discover', '--out-id', '../escape'], '--out-id must match'],
    [['discover', '--out-id', '..'], '--out-id must match'],
    [['discover', '--keywords', 'missing.json'], 'keywords file cannot be read'],
  ])('exits 2 for %j', async (args, message) => {
    const result = await invoke(args, makeDir());
    expect(result.code).toBe(2);
    expect(result.err).toContain(message);
    expect(result.err).toContain('Usage:');
  });

  it('prints help with exit 0', async () => {
    const result = await invoke(['--help'], makeDir());
    expect(result).toMatchObject({ code: 0, err: '' });
    expect(result.out).toContain('check');
    expect(result.out).toContain('discover');
    expect(result.out).toContain('findings');
    expect(result.out).toContain('Examples:\n  review-gdpr.ts check');
  });
});

describe('check command', () => {
  it('exits 0 and prints the opt-out summary', async () => {
    const root = makeDir();
    writeHub(root, OPT_OUT);
    expect(await invoke(['check', '--today', TODAY], root)).toEqual({
      code: 0,
      out: 'check: opted-out, valid until 2027-06-01\n',
      err: '',
    });
  });

  it('uses the current date, a relative --dir and the inline option form', async () => {
    const root = makeDir();
    writeHub(
      root,
      OPT_OUT.replace('2027-06-01', '2026-11-22'),
      'app/adrs/principles/010-gdpr-applicability.md',
    );
    const result = await invoke(['check', '--dir=app'], root);
    expect(result.code).toBe(1);
    expect(result.out).toContain('ERROR adrs/principles/010-gdpr-applicability.md:');
  });

  it('exits 1 and prints one line per failure', async () => {
    const root = makeDir();
    writeHub(root, applicableHub({}, ['retention']));
    const result = await invoke(['check', '--today', TODAY], root);
    expect(result.code).toBe(1);
    expect(result.out).toBe(
      'ERROR adrs/principles/010-gdpr-applicability.md: hub item "retention" has no pointer or reason\ncheck: hub item "retention" has no pointer or reason\n',
    );
  });

  it('prints the JSON shape', async () => {
    const root = makeDir();
    writeHub(root, applicableHub());
    const ok = await invoke(['check', '--json', '--today', TODAY], root);
    expect(ok.code).toBe(0);
    expect(JSON.parse(ok.out)).toMatchObject({
      ok: true,
      findings: [],
      items: expect.arrayContaining([{ id: 'dpo', status: 'pointer', resolved: true }]),
    });
    const failing = await invoke(['check', '--json'], makeDir());
    expect(failing.code).toBe(1);
    expect(JSON.parse(failing.out)).toEqual(
      expect.objectContaining({
        ok: false,
        findings: [
          {
            severity: 'ERROR',
            file: '.',
            line: null,
            message: expect.stringContaining('hub missing'),
          },
        ],
        items: [],
      }),
    );
  });
});

describe('discover command', () => {
  it('prints counts and ends with results-path', async () => {
    const root = makeDir();
    write(root, 'src/a.ts', 'const email = 1;\n');
    const result = await invoke(['discover', '--out-id', 'run42'], root);
    expect(result.code).toBe(0);
    const lines = result.out.trimEnd().split('\n');
    expect(lines[0]).toBe('discover: 1 candidates in 1 files');
    expect(lines[1]).toBe('  pii-field: 1');
    const resultsPath = path.join(root, '.tmp/review-gdpr/run42/discover.json');
    expect(lines.at(-1)).toBe(`results-path: ${resultsPath}`);
    expect(fs.existsSync(resultsPath)).toBe(true);
  });

  it('prints JSON, still writes the file and defaults the id to a timestamp', async () => {
    const root = makeDir();
    write(root, 'src/a.ts', 'const email = 1;\n');
    const result = await invoke(['discover', '--json'], root);
    expect(JSON.parse(result.out)).toEqual({
      items: [{ kind: 'pii-field', name: 'email', file: 'src/a.ts', line: 1, value: '<redacted>' }],
      counts: { 'pii-field': 1 },
      filesListed: 1,
    });
    expect(fs.existsSync(path.join(root, '.tmp/review-gdpr/20261123090807/discover.json'))).toBe(
      true,
    );
  });

  it('extends keywords from --keywords', async () => {
    const root = makeDir();
    write(root, 'src/a.ts', 'const loyaltyCard = 1;\n');
    const keywords = write(makeDir(), 'kw.json', '{"pii":["loyalty_card"]}');
    const result = await invoke(
      ['discover', '--json', '--keywords', keywords, '--out-id', 'k'],
      root,
    );
    expect(JSON.parse(result.out).counts).toEqual({ 'pii-field': 1 });
  });

  it('exits 1 on runtime failures', async () => {
    const root = makeDir();
    write(root, '.tmp', 'a file where the run folder should go');
    const result = await invoke(['discover', '--out-id', 'x'], root);
    expect(result.code).toBe(1);
    expect(result.err).toMatch(/^Error: /u);
  });
});

describe('findings command', () => {
  const findingsPath = (root: string, id: string): string =>
    path.join(root, '.tmp/review-gdpr', id, 'findings.json');

  it('writes a valid findings.json beside the run folder and prints the overview', async () => {
    const root = makeDir();
    writeHub(root, applicableHub({}, ['retention']));
    const result = await invoke(['findings', '--today', TODAY, '--out-id', 'run1'], root);
    expect(result.code).toBe(0);
    expect(result.err).toBe('');
    expect(result.out).toContain('# Findings by review-gdpr');
    expect(result.out).toContain('Only the hub check is included');
    expect(result.out.trimEnd().split('\n').at(-1)).toBe(
      `results-path: ${findingsPath(root, 'run1')}`,
    );
    const file = JSON.parse(fs.readFileSync(findingsPath(root, 'run1'), 'utf8'));
    expect(file.generated_at).toBe(new Date(2026, 10, 23, 9, 8, 7).toISOString());
    expect(file.records).toEqual([
      expect.objectContaining({
        key: 'agentme-adr-policy-501.06-applicable-form@adrs/principles/010-gdpr-applicability.md',
        severity: 'high',
      }),
    ]);
  });

  it('adds the judged findings and drops the missing-input warning', async () => {
    const root = makeDir();
    writeHub(root, OPT_OUT);
    const judged = write(
      root,
      'judged.json',
      JSON.stringify([
        {
          severity: 'WARNING',
          rule: 'agentme-edr-policy-161-consent-and-privacy-ux.03-cookies-trackers-and-sdks',
          file: 'src/app.ts',
          line: 7,
          title: 'Analytics SDK loads before consent',
        },
      ]),
    );
    const result = await invoke(
      ['findings', '--judged', 'judged.json', '--today', TODAY, '--out-id', 'run2'],
      root,
    );
    expect(result.code).toBe(0);
    expect(result.out).not.toContain('Only the hub check');
    expect(fs.existsSync(judged)).toBe(true);
    const file = JSON.parse(fs.readFileSync(findingsPath(root, 'run2'), 'utf8'));
    expect(file.records).toHaveLength(1);
    expect(file.records[0]).toMatchObject({ severity: 'medium', resource: 'src/app.ts:7' });
  });

  it('defaults the run id to a timestamp', async () => {
    const root = makeDir();
    const result = await invoke(['findings', '--today', TODAY], root);
    expect(result.code).toBe(0);
    expect(fs.existsSync(findingsPath(root, '20261123090807'))).toBe(true);
  });

  it.each([
    ['a missing judged file', ['--judged', 'nope.json'], 'ENOENT'],
    ['a bad run id', ['--out-id', '../x'], '--out-id must match'],
    ['a bad date', ['--today', '2026-13-01'], '--today must be a valid'],
  ])('exits 2 for %s', async (_name, args, message) => {
    const result = await invoke(['findings', ...args], makeDir());
    expect(result.code).toBe(2);
    expect(result.err).toContain(message);
  });

  it('exits 2 and writes nothing when the judged file holds a personal data lookalike', async () => {
    const root = makeDir();
    write(
      root,
      'judged.json',
      JSON.stringify([
        { severity: 'ERROR', rule: 'r', file: 'a.ts', title: 'Value jane.doe@example.org stored' },
      ]),
    );
    const result = await invoke(['findings', '--judged', 'judged.json', '--out-id', 'x'], root);
    expect(result.code).toBe(2);
    expect(result.err).toContain('looks like a personal data value');
    expect(result.err).not.toContain('jane.doe');
    expect(fs.existsSync(findingsPath(root, 'x'))).toBe(false);
  });
});
