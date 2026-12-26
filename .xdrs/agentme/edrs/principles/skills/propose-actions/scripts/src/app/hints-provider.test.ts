import { exec, prepare, RUN, worldWithFindings } from '../world_mock';
import type { World } from '../world_mock';
import type { ActionHint, ActionHintsFile } from '../shared/skill-commons';

import { runFetchHints } from './fetch-hints';
import { runPrepareHints } from './prepare-hints';

const HINTS = `${RUN}/action-hints.json`;
const RULES = {
  types: {
    vulnerability: {
      attachments: true,
      facts: [
        { label: 'Owner', field: 'owner' },
        { label: 'Note', field: 'note' },
      ],
      tips: [
        { text: 'Always shown' },
        { text: 'Read the report', field: 'note', contains: 'REPORT' },
      ],
    },
    hygiene: { facts: [{ label: 'Owner', field: 'owner' }] },
  },
};
const ROWS = {
  'code-scanner:CS-1': { attachments: true, fields: { owner: 'Team A', note: 'see\nthe report' } },
  'code-scanner:CS-2': { attachments: false, fields: { owner: 'None' } },
  'code-scanner:CS-3': { fields: { owner: 'Team C' } },
};

const ready = async (): Promise<World> => {
  const world = worldWithFindings();
  await prepare(world);
  world.files.set('/w/rules.json', JSON.stringify(RULES));
  world.files.set('/w/rows.json', JSON.stringify(ROWS));
  return world;
};

const prepareHints = async (world: World, rules = '/w/rules.json') =>
  exec(world, runPrepareHints, [
    '--out-dir',
    RUN,
    '--rules',
    rules,
    '--rows',
    '/w/rows.json',
    '--provider-skill',
    'fetch-tool',
    '--provider-command',
    'fetch-one --key {key}',
  ]);

const hints = (world: World): ActionHint[] => world.json<ActionHintsFile>(HINTS).records;
const hintOf = (world: World, key: string): ActionHint | undefined =>
  hints(world).find((item) => item.key === key);

const fetchHints = async (world: World, extra: string[] = []) =>
  exec(world, runFetchHints, [
    '--out-dir',
    RUN,
    '--provider',
    'fetch-one --path "/w/my tools/x" --key {key}',
    ...extra,
  ]);

describe('prepare-hints', () => {
  it('writes the hints of the rules: pending with files to fetch, fetched without, none when nothing to say', async () => {
    const world = await ready();
    const result = await prepareHints(world);
    expect(result.code).toBe(0);
    expect(result.out).toContain('1 to fetch');
    expect(hintOf(world, 'code-scanner:CS-1')).toEqual({
      key: 'code-scanner:CS-1',
      title: expect.any(String),
      status: 'pending',
      facts: ['Owner: Team A', 'Note: see the report'],
      tips: ['Always shown', 'Read the report'],
    });
    // The row says there is nothing to fetch and 'None' is not a fact: only the fixed tip is left.
    expect(hintOf(world, 'code-scanner:CS-2')).toEqual(
      expect.objectContaining({ status: 'fetched', tips: ['Always shown'] }),
    );
    expect(hintOf(world, 'code-scanner:CS-3')).toEqual(
      expect.objectContaining({ status: 'fetched', facts: ['Owner: Team C'] }),
    );
    expect(world.json<ActionHintsFile>(HINTS).provider).toEqual({
      skill: 'fetch-tool',
      command: 'fetch-one --key {key}',
    });
  });

  it('gives a sensitive type a skipped hint without text', async () => {
    const world = await ready();
    const config = world.json<{ sensitive_types: string[] }>(`${RUN}/.work/config.json`);
    world.files.set(
      `${RUN}/.work/config.json`,
      JSON.stringify({ ...config, sensitive_types: ['vulnerability'] }),
    );
    await prepareHints(world);
    expect(hintOf(world, 'code-scanner:CS-1')).toEqual({
      key: 'code-scanner:CS-1',
      title: expect.any(String),
      status: 'skipped',
      reason: 'sensitive finding type',
    });
  });

  it('makes a failed hint again on a repeat and keeps a fetched one', async () => {
    const world = await ready();
    await prepareHints(world);
    world.answer.current = () => ({ code: 1, stdout: '', stderr: 'boom' });
    await fetchHints(world);
    expect(hintOf(world, 'code-scanner:CS-1')?.status).toBe('failed');
    await prepareHints(world);
    expect(hintOf(world, 'code-scanner:CS-1')?.status).toBe('pending');
    world.answer.current = () => ({
      code: 0,
      stdout: '{"facts":["Attachment: a.pdf"]}',
      stderr: '',
    });
    await fetchHints(world);
    await prepareHints(world);
    expect(hintOf(world, 'code-scanner:CS-1')?.facts).toContain('Attachment: a.pdf');
  });

  it('halts with exit code 2 for a missing rules file or rows that are not an object', async () => {
    const world = await ready();
    expect((await prepareHints(world, '/w/none.json')).code).toBe(2);
    world.files.set('/w/rows.json', '[]');
    const result = await prepareHints(world);
    expect(result.code).toBe(2);
    expect(result.err).toContain('rows must be an object');
    world.files.set('/w/rules.json', '{}');
    expect((await prepareHints(world)).err).toContain('"types" object');
  });
});

describe('fetch-hints', () => {
  const provider = (reply: Record<string, unknown>) => (args: string[]) => ({
    code: 0,
    stdout: JSON.stringify({ ...reply, key: args.at(-1) }),
    stderr: '',
  });

  it('runs the provider without a shell, once per pending hint, and adds its facts after the rule facts', async () => {
    const world = await ready();
    await prepareHints(world);
    world.answer.current = provider({
      facts: ['Attachment: report.pdf', 7],
      files: ['.tmp/report.txt'],
      links: ['https://x.invalid/a'],
    });
    const result = await fetchHints(world);
    expect(result.code).toBe(0);
    expect(world.runs).toEqual([
      {
        program: 'fetch-one',
        args: ['--path', '/w/my tools/x', '--key', 'code-scanner:CS-1'],
      },
    ]);
    expect(hintOf(world, 'code-scanner:CS-1')).toEqual({
      key: 'code-scanner:CS-1',
      title: expect.any(String),
      status: 'fetched',
      facts: ['Owner: Team A', 'Note: see the report', 'Attachment: report.pdf'],
      tips: ['Always shown', 'Read the report'],
      links: ['https://x.invalid/a'],
      files: ['.tmp/report.txt'],
    });
    expect(result.out).toContain('1 fetched, 0 failed, 0 skipped');
  });

  it('marks a failing provider as failed, goes on and exits 0', async () => {
    const world = await ready();
    await prepareHints(world);
    world.answer.current = () => ({ code: 1, stdout: '', stderr: 'line\nsigned out' });
    const failedRun = await fetchHints(world);
    expect(failedRun.code).toBe(0);
    expect(hintOf(world, 'code-scanner:CS-1')).toEqual(
      expect.objectContaining({ status: 'failed', reason: 'signed out' }),
    );
    expect(failedRun.out).toContain('1 failed');
    world.answer.current = () => ({ code: 0, stdout: 'not json', stderr: '' });
    await fetchHints(world);
    expect(hintOf(world, 'code-scanner:CS-1')?.reason).toBe('the provider did not print JSON');
    world.answer.current = () => ({
      code: 0,
      stdout: JSON.stringify({ status: 'failed', reason: 'no records' }),
      stderr: '',
    });
    await fetchHints(world);
    expect(hintOf(world, 'code-scanner:CS-1')?.reason).toBe('no records');
  });

  it('does not run the provider for fetched or skipped hints and ignores unknown keys', async () => {
    const world = await ready();
    await prepareHints(world);
    await fetchHints(world);
    world.runs.length = 0;
    const config = world.json<{ sensitive_types: string[] }>(`${RUN}/.work/config.json`);
    world.files.set(
      `${RUN}/.work/config.json`,
      JSON.stringify({ ...config, sensitive_types: ['hygiene'] }),
    );
    await prepareHints(world);
    const result = await fetchHints(world, [
      '--keys',
      'code-scanner:CS-1,code-scanner:CS-3,x:NOPE',
    ]);
    expect(world.runs).toEqual([]);
    expect(result.out).toContain('x:NOPE is not a finding with a hint');
    expect(result.out).toContain('1 fetched, 0 failed, 1 skipped');
  });

  it('halts with exit code 2 without action-hints.json or without a provider', async () => {
    const world = await ready();
    expect((await fetchHints(world)).err).toContain('run prepare-hints first');
    await prepareHints(world);
    const empty = await exec(world, runFetchHints, ['--out-dir', RUN, '--provider', '  ']);
    expect(empty.code).toBe(2);
  });
});
