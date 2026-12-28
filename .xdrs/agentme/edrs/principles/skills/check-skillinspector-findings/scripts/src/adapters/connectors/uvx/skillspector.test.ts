import { OSV_DB_ENV } from '../../../shared/constants';

import { type Runner, ToolMissingError, nodeRunner, runScan, scanArgs } from './skillspector';

describe('scanArgs', () => {
  it('builds the pinned static command (policy / contract compliance)', () => {
    expect(scanArgs({ skillDir: '/c/demo', outputFile: '/r/demo.json' })).toEqual([
      '--system-certs',
      '--python',
      '3.13',
      'skillspector==2.14.0',
      'scan',
      '/c/demo',
      '--no-llm',
      '--format',
      'json',
      '--output',
      '/r/demo.json',
    ]);
  });

  it('adds the baseline only when there is one (edge case)', () => {
    const args = scanArgs({ skillDir: '/c', outputFile: '/o', baselineFile: '/b.yaml' });
    expect(args.slice(-2)).toEqual(['--baseline', '/b.yaml']);
  });
});

describe('runScan', () => {
  it('starts the launcher and sets the offline OSV database only when asked (security)', async () => {
    const calls: { bin: string; env: NodeJS.ProcessEnv }[] = [];
    const runner: Runner = async (bin, _args, env) => {
      calls.push({ bin, env });
      return { code: 0, stderr: '' };
    };
    await runScan(runner, { skillDir: '/c', outputFile: '/o' }, { PATH: '/bin' });
    await runScan(runner, { skillDir: '/c', outputFile: '/o', osvDb: '/db' }, { PATH: '/bin' });
    expect(calls[0]).toEqual({ bin: 'uvx', env: { PATH: '/bin' } });
    expect(calls[1]?.env).toEqual({ PATH: '/bin', [OSV_DB_ENV]: '/db' });
  });
});

describe('nodeRunner', () => {
  it('returns the exit code of a process that fails (integration)', async () => {
    const result = await nodeRunner(
      'node',
      ['-e', 'process.stderr.write("bad"); process.exit(3)'],
      process.env,
    );
    expect(result).toEqual({ code: 3, stderr: 'bad' });
    const ok = await nodeRunner('node', ['-e', '0'], process.env);
    expect(ok.code).toBe(0);
  });

  it('halts with directions when the binary is missing (adversarial/invalid)', async () => {
    await expect(nodeRunner('definitely-missing-bin-xyz', [], process.env)).rejects.toThrow(
      ToolMissingError,
    );
  });
});
