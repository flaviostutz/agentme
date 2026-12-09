import { runReferencesFormat } from './references';
import { candidate, createWorld, putJson } from './world_mock';

describe('runReferencesFormat', () => {
  const setup = (): ReturnType<typeof createWorld> => {
    const world = createWorld();
    putJson(world, 'run/data/candidates.json', [
      candidate({ id: 'S1', authors: ['Zoe Zed'] }),
      candidate({ id: 'S2', authors: ['Ana Alpha'] }),
      candidate({ id: 'S3', authors: ['Not Included'] }),
    ]);
    putJson(world, 'run/data/scores.json', { sources: [{ id: 'S1' }, { id: 'S2' }] });
    return world;
  };

  it('prints included sources sorted by surname with S-ids', () => {
    const world = setup();
    expect(runReferencesFormat(['--run', 'run'], world.deps)).toBe(0);
    const lines = world.stdout.join('').trim().split('\n');
    expect(lines).toHaveLength(2);
    expect(lines[0]).toMatch(/^- Alpha, A\. \(2018\)\..*\[S2\]$/u);
  });

  it('prints JSON with in-text citations', () => {
    const world = setup();
    runReferencesFormat(['--run', 'run', '--json'], world.deps);
    expect(JSON.parse(world.stdout.join(''))).toEqual([
      expect.objectContaining({ id: 'S2', cite: 'Alpha (2018)' }),
      expect.objectContaining({ id: 'S1', cite: 'Zed (2018)' }),
    ]);
  });

  it('requires scores first', () => {
    expect(() => runReferencesFormat(['--run', 'run'], createWorld().deps)).toThrow(
      /score command first/,
    );
  });
});
