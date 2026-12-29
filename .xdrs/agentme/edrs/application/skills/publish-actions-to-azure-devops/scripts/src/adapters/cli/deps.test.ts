import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import nodePath from 'node:path';

import { PLAN_USAGE, runPlan } from '../../app/plan-command';
import { createWorld, fixture } from '../../app/world_mock';
import { filesConnector } from '../connectors/local-fs/files';

import { defaultDeps, runCli } from './deps';

const CACHE = nodePath.resolve(__dirname, '../../../.cache');

describe('runCli', () => {
  it('prints the help without running the command', async () => {
    const w = createWorld();
    const command = jest.fn();
    expect(await runCli(command, 'x.ts --a', ['--help'], w.deps)).toBe(0);
    expect(w.stdout.join('')).toContain('Usage: x.ts --a');
    expect(command).not.toHaveBeenCalled();
  });

  it('exits 2 for usage errors and invalid standard files and 1 for anything else', async () => {
    const w = createWorld({ '/a.json': '{"kind":"actions"}' });
    expect(await runCli(runPlan, PLAN_USAGE, ['--nope'], w.deps)).toBe(2);
    expect(
      await runCli(
        runPlan,
        PLAN_USAGE,
        [
          '--actions',
          '/a.json',
          '--backlog-url',
          'https://dev.example.invalid/o/p',
          '--out-dir',
          '/r',
        ],
        w.deps,
      ),
    ).toBe(2);
    expect(
      await runCli(
        runPlan,
        PLAN_USAGE,
        [
          '--actions',
          '/missing.json',
          '--backlog-url',
          'https://dev.example.invalid/o/p',
          '--out-dir',
          '/r',
        ],
        w.deps,
      ),
    ).toBe(1);
    expect(w.stderr.join('')).toContain('Error:');
  });

  it('runs a command and returns its code', async () => {
    const w = createWorld();
    expect(await runCli(async () => 0, 'u', [], w.deps)).toBe(0);
  });
});

describe('local files and default deps', () => {
  it('writes standard and text files, creating the folders, and reads them back', async () => {
    mkdirSync(CACHE, { recursive: true });
    const dir = mkdtempSync(nodePath.join(CACHE, 'files-'));
    try {
      const actions = fixture('actions.json');
      await filesConnector.writeText(nodePath.join(dir, 'a', 'b.json'), actions);
      expect(await filesConnector.readText(nodePath.join(dir, 'a', 'b.json'))).toBe(actions);
      const file = await filesConnector.readStandard(nodePath.join(dir, 'a', 'b.json'), 'actions');
      await filesConnector.writeStandard(nodePath.join(dir, 'c', 'd.json'), file);
      expect(JSON.parse(readFileSync(nodePath.join(dir, 'c', 'd.json'), 'utf8')).kind).toBe(
        'actions',
      );
      await expect(
        filesConnector.writeStandard(nodePath.join(dir, 'e.json'), {
          ...file,
          schema_version: 9,
        } as never),
      ).rejects.toThrow();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('wires the real files, stdout and clock', () => {
    const deps = defaultDeps();
    expect(deps.files).toBe(filesConnector);
    expect(Number.isNaN(Date.parse(deps.now()))).toBe(false);
    const out = jest.spyOn(process.stdout, 'write').mockImplementation(() => true);
    const err = jest.spyOn(process.stderr, 'write').mockImplementation(() => true);
    deps.output.out('o');
    deps.output.err('e');
    expect(out).toHaveBeenCalledWith('o');
    expect(err).toHaveBeenCalledWith('e');
    out.mockRestore();
    err.mockRestore();
  });
});
