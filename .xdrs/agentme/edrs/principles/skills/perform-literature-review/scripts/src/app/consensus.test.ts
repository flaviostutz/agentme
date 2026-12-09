import { consensusFor, labelFor, parseStances, runConsensus } from './consensus';
import type { Scored } from './scoring';
import { createWorld, getJson, putJson } from './world_mock';

const source = (
  id: string,
  score: number,
  year = 2015,
  design: Scored['design'] = 'observational',
): Scored => ({
  id,
  cite: id,
  kind: 'scholarly',
  year,
  design,
  relevance: 'core',
  citedByCount: 1,
  impact: 0.5,
  quality: 0.5,
  score,
  flags: [],
});

const item = { id: 'C1', name: 'Tipping point', category: 'debate' as const };

const row = (
  overrides: Partial<Parameters<typeof labelFor>[0]>,
): Parameters<typeof labelFor>[0] => ({
  item: 'C1',
  name: 'x',
  category: 'concept',
  supporters: 0,
  supportWeight: 0,
  challengers: 0,
  challengeWeight: 0,
  supportShare: null,
  synthesisSupports: false,
  recentShare: null,
  ...overrides,
});

describe('labelFor', () => {
  it('labels contested at challenge share exactly 0.30 with 2 challengers', () => {
    expect(
      labelFor(
        row({
          supporters: 4,
          supportWeight: 7,
          challengers: 2,
          challengeWeight: 3,
          supportShare: 0.7,
        }),
      ),
    ).toBe('contested');
    expect(
      labelFor(
        row({
          supporters: 4,
          supportWeight: 7,
          challengers: 1,
          challengeWeight: 3,
          supportShare: 0.7,
        }),
      ),
    ).toBe('marginal');
  });

  it('labels established through a synthesis even with 1 supporter', () => {
    expect(
      labelFor(
        row({ supporters: 1, supportWeight: 0.9, supportShare: 1, synthesisSupports: true }),
      ),
    ).toBe('established');
    expect(labelFor(row({ supporters: 5, supportWeight: 3, supportShare: 0.8 }))).toBe(
      'established',
    );
    expect(labelFor(row({ supporters: 4, supportWeight: 3, supportShare: 1 }))).toBe('marginal');
  });

  it('labels emerging from recent support and marginal otherwise', () => {
    expect(
      labelFor(row({ supporters: 2, supportWeight: 1, supportShare: 0.7, recentShare: 0.6 })),
    ).toBe('emerging');
    expect(
      labelFor(row({ supporters: 2, supportWeight: 1, supportShare: 0.7, recentShare: 0.5 })),
    ).toBe('marginal');
    expect(labelFor(row({}))).toBe('marginal');
  });
});

describe('consensusFor', () => {
  it('sums weights once per source and ignores neutral and unknown sources', () => {
    const sources = new Map([
      ['S1', source('S1', 0.9, 2024, 'synthesis')],
      ['S2', source('S2', 0.5, 2010)],
      ['S3', source('S3', 0.4)],
    ]);
    const result = consensusFor(
      item,
      [
        { source: 'S1', item: 'C1', stance: 'supports' },
        { source: 'S1', item: 'C1', stance: 'supports' },
        { source: 'S2', item: 'C1', stance: 'supports' },
        { source: 'S3', item: 'C1', stance: 'neutral' },
        { source: 'S9', item: 'C1', stance: 'challenges' },
        { source: 'S2', item: 'C2', stance: 'challenges' },
      ],
      sources,
      2026,
    );
    expect(result).toMatchObject({
      supporters: 2,
      supportWeight: 1.4,
      challengers: 0,
      supportShare: 1,
      synthesisSupports: true,
      recentShare: 0.64,
      label: 'established',
    });
  });
});

describe('parseStances', () => {
  const valid = { items: [item], stances: [{ source: 'S1', item: 'C1', stance: 'supports' }] };

  it('accepts a valid file', () => {
    expect(parseStances(valid).items).toHaveLength(1);
  });

  it.each([
    [{ ...valid, items: [{ ...item, id: 'X1' }] }, /C3/],
    [{ ...valid, items: [item, item] }, /duplicate/],
    [{ ...valid, stances: [{ source: 'S1', item: 'C9', stance: 'supports' }] }, /not in items/],
    [{ ...valid, stances: [{ source: 'S1', item: 'C1', stance: 'likes' }] }, /stance/],
    [
      {
        items: Array.from({ length: 13 }, (_, index) => ({ ...item, id: `C${index + 1}` })),
        stances: [],
      },
      /at most 12/,
    ],
  ])('refuses %#', (value, pattern) => {
    expect(() => parseStances(value)).toThrow(pattern);
  });
});

describe('runConsensus', () => {
  it('writes consensus.json, prints the table and warns', () => {
    const world = createWorld();
    putJson(world, 'run/data/scores.json', {
      scoringVersion: 1,
      nowYear: 2026,
      sources: [source('S1', 0.9, 2025)],
    });
    putJson(world, 'run/data/stances.json', {
      items: [item],
      stances: [
        { source: 'S1', item: 'C1', stance: 'supports' },
        { source: 'S7', item: 'C1', stance: 'supports' },
      ],
    });
    expect(runConsensus(['--run', 'run'], world.deps)).toBe(0);
    const written = getJson(world, 'run/data/consensus.json') as {
      consensusVersion: number;
      ignoredSources: string[];
    };
    expect(written.consensusVersion).toBe(1);
    expect(written.ignoredSources).toEqual(['S7']);
    expect(world.stdout.join('')).toContain(
      '| C1 Tipping point | debate | 1 (0.9) | 0 (0) | 1.00 | no | 1.00 | marginal |',
    );
    expect(world.stderr.join('')).toMatch(/only 1 items[\s\S]*S7/);
  });

  it('requires scores first and a valid year', () => {
    const world = createWorld();
    expect(() => runConsensus(['--run', 'run'], world.deps)).toThrow(/score command first/);
    putJson(world, 'run/data/scores.json', { scoringVersion: 1, nowYear: 2026, sources: [] });
    expect(() => runConsensus(['--run', 'run', '--now-year', 'x'], world.deps)).toThrow(
      /--now-year/,
    );
  });
});
