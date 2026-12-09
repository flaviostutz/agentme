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

  it('builds default deps from the environment', () => {
    const previous = process.env['OPENALEX_BASE_URL'];
    process.env['OPENALEX_BASE_URL'] = 'http://127.0.0.1:9';
    expect(defaultDeps().baseUrl).toBe('http://127.0.0.1:9');
    delete process.env['OPENALEX_BASE_URL'];
    expect(defaultDeps().baseUrl).toBe('https://api.openalex.org');
    if (previous !== undefined) process.env['OPENALEX_BASE_URL'] = previous;
  });
});
