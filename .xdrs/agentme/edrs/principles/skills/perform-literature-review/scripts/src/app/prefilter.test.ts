import { matchCount, parseKeywords, prefilter, runSnowballPrefilter } from './prefilter';
import { candidate, createWorld, getJson, openalexWork, putJson } from './world_mock';

describe('keywords', () => {
  it('parses and matches whole words without accents', () => {
    expect(parseKeywords('Carbon sink, amazônia, ,carbon sink')).toEqual([
      'carbon sink',
      'amazonia',
    ]);
    expect(() => parseKeywords(' , ')).toThrow(/at least one/);
    expect(
      matchCount('The Amazônia carbon sink weakens', ['carbon sink', 'amazonia', 'soil']),
    ).toBe(2);
    expect(matchCount('carbonate rocks', ['carbon'])).toBe(0);
  });
});

describe('prefilter', () => {
  it('drops known and non-matching works and ranks by matches', () => {
    const works = [
      openalexWork(1, { title: 'Soil only', abstract: null }),
      openalexWork(2, { title: 'Amazon carbon sink', abstract: 'amazon' }),
      openalexWork(3, { title: 'Amazon rainfall' }),
      openalexWork(4, { title: 'Unrelated', abstract: 'nothing' }),
    ];
    const kept = prefilter(works, ['amazon', 'carbon sink'], new Set(['oa:W3']), 5);
    expect(kept.map((ranked) => ranked.work['id'])).toEqual(['https://openalex.org/W2']);
  });

  it('runs end to end with a cap', () => {
    const world = createWorld();
    putJson(world, 'run/data/candidates.json', [
      candidate({ id: 'S1', openalexId: 'W1', doi: '10.1000/w1' }),
    ]);
    putJson(world, 'refs.json', { results: [openalexWork(1), openalexWork(2), openalexWork(3)] });
    expect(
      runSnowballPrefilter(
        [
          '--run',
          'run',
          '--input',
          'refs.json',
          '--keywords',
          'carbon',
          '--out',
          'out.json',
          '--max',
          '1',
        ],
        world.deps,
      ),
    ).toBe(0);
    expect((getJson(world, 'out.json') as { results: unknown[] }).results).toHaveLength(1);
    expect(JSON.parse(world.stdout[0] ?? '')).toMatchObject({ received: 3, kept: 1 });
    expect(() =>
      runSnowballPrefilter(
        ['--run', 'run', '--input', 'refs.json', '--keywords', 'c', '--out', 'o', '--max', '99'],
        world.deps,
      ),
    ).toThrow(/--max/);
  });
});
