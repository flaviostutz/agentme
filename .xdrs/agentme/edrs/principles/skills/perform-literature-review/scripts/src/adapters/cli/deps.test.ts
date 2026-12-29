import { runCandidatesMerge } from '../../app/candidates';
import { runChildImport } from '../../app/child-import';
import { runConsensus } from '../../app/consensus';
import { runFulltextConvert } from '../../app/fulltext';
import { runGraph } from '../../app/graph';
import { runSnowballPrefilter } from '../../app/prefilter';
import { runPrismaCount } from '../../app/prisma';
import { runReviewRatioCheck } from '../../app/ratio';
import { runReferencesFormat } from '../../app/references';
import { runScore } from '../../app/scoring';
import { createWorld } from '../../app/world_mock';
import { usageError } from '../../shared/errors';

import { defaultDeps, runCli } from './deps';

describe('--help (agentme-edr-104)', () => {
  it.each([
    ['candidates-merge', runCandidatesMerge],
    ['child-import', runChildImport],
    ['consensus', runConsensus],
    ['fulltext-convert', runFulltextConvert],
    ['graph', runGraph],
    ['prisma-count', runPrismaCount],
    ['references-format', runReferencesFormat],
    ['review-ratio-check', runReviewRatioCheck],
    ['score', runScore],
    ['snowball-prefilter', runSnowballPrefilter],
  ])('%s prints usage and examples to stdout and exits 0', async (name, command) => {
    for (const flag of ['--help', '-h']) {
      const world = createWorld();
      expect(await runCli(command, [flag], world.deps)).toBe(0);
      expect(world.stdout.join('')).toContain(`Usage: ${name} `);
      expect(world.stdout.join('')).toContain(`Examples:\n  ${name} `);
      expect(world.stderr).toEqual([]);
    }
  });
});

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
