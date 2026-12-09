import { createWorld } from '../../app/world_mock';
import { usageError } from '../../shared/errors';

import { defaultDeps, runCli } from './deps';

describe('runCli', () => {
  it('maps exit codes and prints errors', async () => {
    const world = createWorld();
    expect(await runCli(() => 3, [], world.deps)).toBe(3);
    expect(
      await runCli(
        () => {
          throw usageError('bad');
        },
        [],
        world.deps,
      ),
    ).toBe(2);
    expect(
      await runCli(
        async () => {
          throw new Error('boom');
        },
        [],
        world.deps,
      ),
    ).toBe(1);
    expect(world.stderr.join('')).toBe('Error: bad\nError: boom\n');
  });

  it('builds default deps', () => {
    const deps = defaultDeps();
    expect(deps.clock.today()).toMatch(/^\d{4}-\d{2}-\d{2}$/u);
    expect(deps.proc.run('definitely-not-a-binary-xyz', [], 1000).code).toBe(127);
    expect(deps.proc.run('node', ['-e', 'process.stdout.write("hi")'], 10_000)).toEqual({
      code: 0,
      stdout: 'hi',
      stderr: '',
    });
  });
});
