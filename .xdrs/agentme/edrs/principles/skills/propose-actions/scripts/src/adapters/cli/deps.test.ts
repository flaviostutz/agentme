import { promises as fs } from 'node:fs';
import nodePath from 'node:path';

import { runBuild } from '../../app/build';
import { runCandidates } from '../../app/candidates';
import { runCheck } from '../../app/check';
import { runUpsert } from '../../app/upsert';
import type { Deps } from '../../app/ports';
import { ExitError, usageError } from '../../shared/errors';
import { FIXTURES } from '../../world_mock';
import { localFsStore } from '../connectors/local-fs/store';

import { defaultDeps, runCli, runProgram } from './deps';

const SCRATCH = nodePath.resolve(__dirname, '../../../.cache/e2e');
const TODAY = '2026-05-04';

type Out = { out: string[]; err: string[] };

const depsIn = (cwd: string, sink: Out): Deps => ({
  store: localFsStore(),
  run: runProgram,
  cwd,
  now: () => new Date(`${TODAY}T10:00:00Z`),
  out: (text) => sink.out.push(text),
  err: (text) => sink.err.push(text),
});

describe('runProgram', () => {
  it('returns the output and exit code of a program, and a failure for a missing one', async () => {
    const ok = await runProgram(process.execPath, ['-e', 'console.log("hi")'], '/', 10_000);
    expect(ok).toEqual({ code: 0, stdout: 'hi\n', stderr: '' });
    const bad = await runProgram(process.execPath, ['-e', 'process.exit(3)'], '/', 10_000);
    expect(bad.code).toBe(3);
    const missing = await runProgram('no-such-program-xyz', [], '/', 10_000);
    expect(missing.code).toBe(1);
    expect(missing.stderr).not.toBe('');
  });
});

describe('runCli', () => {
  const sink = (): Out => ({ out: [], err: [] });

  it('prints the help and returns 0', async () => {
    const out = sink();
    const code = await runCli(async () => 1, ['--help'], depsIn('/', out), 'tool --x');
    expect(code).toBe(0);
    expect(out.out.join('')).toContain('Usage: tool --x');
  });

  it('maps the exit codes of the errors', async () => {
    const out = sink();
    const deps = depsIn('/', out);
    expect(await runCli(async () => 0, [], deps, 'u')).toBe(0);
    expect(
      await runCli(
        async () => {
          throw usageError('bad input');
        },
        [],
        deps,
        'u',
      ),
    ).toBe(2);
    expect(
      await runCli(
        async () => {
          throw new ExitError(3, 'ask');
        },
        [],
        deps,
        'u',
      ),
    ).toBe(3);
    expect(
      await runCli(
        async () => {
          throw new Error('boom');
        },
        [],
        deps,
        'u',
      ),
    ).toBe(1);
    expect(out.err.join('')).toContain('bad input');
    expect(out.err.join('')).toContain('ERROR: boom');
  });

  it('builds the default dependencies on the local disk', () => {
    expect(defaultDeps().cwd).toBe(process.cwd());
  });
});

describe('end to end on the disk: candidates, upsert-action, build, check', () => {
  const cwd = nodePath.join(SCRATCH, 'work');

  beforeAll(async () => {
    await fs.rm(SCRATCH, { recursive: true, force: true });
    await fs.mkdir(cwd, { recursive: true });
    await fs.mkdir(nodePath.join(cwd, 'docs'), { recursive: true });
    await fs.writeFile(nodePath.join(cwd, 'docs/guide.md'), '# Guide\n');
  });

  afterAll(async () => {
    await fs.rm(SCRATCH, { recursive: true, force: true });
  });

  it('merges two producers into one plan whose chat.md matches the golden file', async () => {
    const sink = { out: [], err: [] } as Out;
    const deps = depsIn(cwd, sink);
    const run = async (command: Parameters<typeof runCli>[0], argv: string[]): Promise<number> => {
      sink.out.length = 0;
      sink.err.length = 0;
      return runCli(command, argv, deps, 'u');
    };
    const runDir = nodePath.join(cwd, '.tmp/propose-actions/dry-run');

    expect(
      await run(runCandidates, [
        '--findings',
        nodePath.join(FIXTURES, 'code-scanner'),
        '--findings',
        nodePath.join(FIXTURES, 'audit-tool/findings.json'),
        '--run-name',
        'dry-run',
      ]),
    ).toBe(3);
    expect(sink.err.join('')).toContain('NEEDS ANSWER');

    expect(
      await run(runCandidates, [
        '--findings',
        nodePath.join(FIXTURES, 'code-scanner'),
        '--findings',
        nodePath.join(FIXTURES, 'audit-tool/findings.json'),
        '--run-name',
        'dry-run',
        '--assume-defaults',
      ]),
    ).toBe(0);
    expect(sink.out.join('')).toContain(`run-dir: ${runDir}`);

    expect(
      await run(runUpsert, [
        '--out-dir',
        runDir,
        '--file',
        nodePath.join(FIXTURES, 'actions-batch.json'),
      ]),
    ).toBe(0);
    expect(await run(runCheck, ['--out-dir', runDir])).toBe(2);
    expect(await run(runBuild, ['--out-dir', runDir])).toBe(2);
    expect(await run(runBuild, ['--out-dir', runDir, '--placeholders'])).toBe(0);
    const printed = sink.out.join('');
    expect(await run(runCheck, ['--out-dir', runDir])).toBe(0);

    const chat = await fs.readFile(nodePath.join(runDir, 'chat.md'), 'utf8');
    const golden = await fs.readFile(nodePath.join(FIXTURES, 'golden/chat.md'), 'utf8');
    expect(chat.replaceAll('.tmp/propose-actions/dry-run', '<RUN>')).toBe(golden);
    const report = await fs.readFile(nodePath.join(runDir, 'actions.md'), 'utf8');
    const goldenReport = await fs.readFile(nodePath.join(FIXTURES, 'golden/actions.md'), 'utf8');
    expect(report.replaceAll(runDir, '<RUN>')).toBe(goldenReport);
    expect(printed).toContain(`results-path: ${runDir}/`);
    await expect(fs.access(nodePath.join(runDir, 'actions.md'))).resolves.toBeUndefined();
    await expect(fs.access(nodePath.join(runDir, 'actions.json'))).resolves.toBeUndefined();
  });
});
