import { createWorld } from '../../app/world_mock';
import { usageError } from '../../shared/errors';

import { defaultDeps, runCli } from './deps';

describe('runCli', () => {
  it('returns the command exit code', async () => {
    expect(await runCli(async () => 0, [], createWorld().deps)).toBe(0);
  });

  it('maps usage errors to 2 and other failures to 1', async () => {
    const world = createWorld();
    expect(
      await runCli(
        async () => {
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

  it('applies --max-rps to the throttle and hides it from the command (acceptance)', async () => {
    const world = createWorld();
    const setMaxRps = jest.fn();
    world.deps.throttle.setMaxRps = setMaxRps;
    const seen: string[][] = [];
    const code = await runCli(
      async (argv) => {
        seen.push([...argv]);
        return 0;
      },
      ['--id', 'W1', '--max-rps', '5'],
      world.deps,
    );
    expect(code).toBe(0);
    expect(setMaxRps).toHaveBeenCalledWith(5);
    expect(seen).toEqual([['--id', 'W1']]);
  });

  it('exits 2 for an invalid --max-rps (adversarial/invalid)', async () => {
    const world = createWorld();
    const command = jest.fn(async () => 0);
    expect(await runCli(command, ['--max-rps', '0'], world.deps)).toBe(2);
    expect(command).not.toHaveBeenCalled();
    expect(world.stderr.join('')).toContain('--max-rps must be a number above 0');
  });

  it('builds default deps from the environment', () => {
    const previous = process.env['OPENALEX_BASE_URL'];
    process.env['OPENALEX_BASE_URL'] = 'http://127.0.0.1:9';
    expect(defaultDeps().baseUrl).toBe('http://127.0.0.1:9');
    delete process.env['OPENALEX_BASE_URL'];
    expect(defaultDeps().baseUrl).toBe('https://api.openalex.org');
    if (previous !== undefined) process.env['OPENALEX_BASE_URL'] = previous;
  });
});
