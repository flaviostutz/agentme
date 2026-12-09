import { latestScreening, loadCandidates, requireRun } from './model';
import { createWorld, putJson } from './world_mock';

describe('model', () => {
  it('keeps the latest screening stage per source', () => {
    const latest = latestScreening([
      { id: 'S1', decision: 'include', stage: 'fulltext', relevance: 'core', reason: null },
      { id: 'S1', decision: 'exclude', stage: 'title', relevance: null, reason: 'off-topic' },
    ]);
    expect(latest.get('S1')?.stage).toBe('fulltext');
  });

  it('validates the run folder and candidates file', () => {
    const world = createWorld();
    expect(() => requireRun(world.deps.files, 'nope')).toThrow(/does not exist/);
    putJson(world, 'run/data/candidates.json', { not: 'array' });
    expect(() => loadCandidates(world.deps.files, 'run')).toThrow(/array/);
  });
});
