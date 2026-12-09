import { runChildImport } from './child-import';
import { candidate, createWorld, getJson, putJson } from './world_mock';

describe('runChildImport', () => {
  it('merges child included sources into the parent with screening and appraisal', () => {
    const world = createWorld();
    world.dirs.add('root/kid');
    putJson(world, 'run/data/candidates.json', [candidate({ id: 'S1', doi: '10.1000/shared' })]);
    putJson(world, 'run/data/screening.json', [
      { id: 'S1', decision: 'include', stage: 'abstract', relevance: 'core' },
    ]);
    putJson(world, 'root/kid/data/candidates.json', [
      candidate({ id: 'S1', doi: '10.1000/shared', openalexId: 'W1x' }),
      candidate({ id: 'S2', doi: '10.1000/new', openalexId: 'W2x' }),
      candidate({ id: 'S3', doi: '10.1000/excluded', openalexId: 'W3x' }),
    ]);
    putJson(world, 'root/kid/data/scores.json', {
      sources: [
        { id: 'S1', relevance: 'core' },
        { id: 'S2', relevance: 'peripheral' },
      ],
    });
    putJson(world, 'root/kid/data/appraisal.json', [
      { id: 'S2', design: 'experimental', peerReviewed: true, fullText: 'full' },
    ]);
    expect(runChildImport(['--run', 'run', '--child', 'root/kid'], world.deps)).toBe(0);
    const out = JSON.parse(world.stdout.join('')) as Record<string, unknown>;
    expect(out).toMatchObject({
      child: 'kid',
      added: 1,
      duplicates: 1,
      mappings: [
        { child: 'S1', parent: 'S1', added: false, reincluded: false },
        { child: 'S2', parent: 'S2', added: true, reincluded: false },
      ],
    });
    const candidates = getJson(world, 'run/data/candidates.json') as {
      id: string;
      origin: string;
      originDetail: string;
    }[];
    expect(candidates[1]).toMatchObject({ id: 'S2', origin: 'child', originDetail: 'kid' });
    expect(getJson(world, 'run/data/screening.json')).toContainEqual({
      id: 'S2',
      decision: 'include',
      stage: 'abstract',
      relevance: 'peripheral',
      reason: null,
    });
    expect(getJson(world, 'run/data/appraisal.json')).toEqual([
      { id: 'S2', design: 'experimental', peerReviewed: true, fullText: 'full', limitations: null },
    ]);
    expect(getJson(world, 'run/data/merge-log.json')).toEqual([
      expect.objectContaining({ origin: 'child', detail: 'kid', received: 2 }),
    ]);
  });

  it.each([
    ['title', 'abstract'],
    ['fulltext', 'fulltext'],
  ])('re-includes a parent source excluded at %s stage', (priorStage, expectedStage) => {
    const world = createWorld();
    world.dirs.add('root/kid');
    putJson(world, 'run/data/candidates.json', [candidate({ id: 'S7', doi: '10.1000/shared' })]);
    putJson(world, 'run/data/screening.json', [
      { id: 'S7', decision: 'exclude', stage: priorStage, reason: 'off-topic' },
    ]);
    putJson(world, 'root/kid/data/candidates.json', [
      candidate({ id: 'S1', doi: '10.1000/shared', openalexId: 'W1x' }),
    ]);
    putJson(world, 'root/kid/data/scores.json', { sources: [{ id: 'S1', relevance: 'core' }] });
    expect(runChildImport(['--run', 'run', '--child', 'root/kid'], world.deps)).toBe(0);
    const out = JSON.parse(world.stdout.join('')) as Record<string, unknown>;
    expect(out['mappings']).toEqual([
      { child: 'S1', parent: 'S7', added: false, reincluded: true },
    ]);
    expect(getJson(world, 'run/data/screening.json')).toContainEqual({
      id: 'S7',
      decision: 'include',
      stage: expectedStage,
      relevance: 'core',
      reason: null,
    });
  });

  it('requires a finished child', () => {
    const world = createWorld();
    world.dirs.add('kid');
    expect(() => runChildImport(['--run', 'run', '--child', 'kid'], world.deps)).toThrow(
      /finish it first/,
    );
  });
});
