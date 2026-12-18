import { createWorld } from '../../app/world_mock';
import { ExitError, usageError } from '../../shared/errors';

import { runCli } from './deps';

describe('runCli', () => {
  it('returns the command exit code', async () => {
    const world = createWorld();
    expect(await runCli(() => 0, [], world.deps)).toBe(0);
  });

  it('applies --max-rps to the throttle and hides it from the command (acceptance)', async () => {
    const world = createWorld();
    const setMaxRps = jest.fn();
    world.deps.throttle.setMaxRps = setMaxRps;
    const seen: string[][] = [];
    const code = await runCli(
      (argv) => {
        seen.push([...argv]);
        return 0;
      },
      ['--pr-url', 'u', '--max-rps', '5'],
      world.deps,
    );
    expect(code).toBe(0);
    expect(setMaxRps).toHaveBeenCalledWith(5);
    expect(seen).toEqual([['--pr-url', 'u']]);
  });

  it('exits 2 for an invalid --max-rps (adversarial/invalid)', async () => {
    const world = createWorld();
    const command = jest.fn(() => 0);
    expect(await runCli(command, ['--max-rps', 'abc'], world.deps)).toBe(2);
    expect(command).not.toHaveBeenCalled();
    expect(world.stderr.join('')).toContain('--max-rps must be a number above 0');
  });

  it('maps usage errors to 2 and prints them', async () => {
    const world = createWorld();
    const code = await runCli(
      () => {
        throw usageError('bad input');
      },
      [],
      world.deps,
    );
    expect(code).toBe(2);
    expect(world.stderr.join('')).toBe('Error: bad input\n');
  });

  it('maps other failures to 1 and prefers the CLI stderr', async () => {
    const world = createWorld();
    const code = await runCli(
      () => {
        throw Object.assign(new Error('Command failed'), { stderr: 'gh: HTTP 404\n' });
      },
      [],
      world.deps,
    );
    expect(code).toBe(1);
    expect(world.stderr.join('')).toBe('Error: gh: HTTP 404\n');
    expect(new ExitError(5, 'x').code).toBe(5);
  });
});
