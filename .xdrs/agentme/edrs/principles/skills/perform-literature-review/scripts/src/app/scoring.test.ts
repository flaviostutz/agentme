import type { ScreeningEntry } from './model';
import {
  impactOf,
  provisionalDesign,
  runScore,
  scoreCandidate,
  scoreRun,
  venueFactor,
} from './scoring';
import { candidate, createWorld, getJson, putJson } from './world_mock';

const include = (id: string, relevance: 'core' | 'peripheral' = 'core'): ScreeningEntry => ({
  id,
  decision: 'include',
  stage: 'abstract',
  relevance,
  reason: null,
});

describe('impactOf', () => {
  it('uses the percentile, grey tiers and neutral values', () => {
    const flags: string[] = [];
    expect(impactOf(candidate({ id: 'S1', percentile: 0.97 }), 2026, flags)).toBe(0.97);
    expect(impactOf(candidate({ id: 'S1', kind: 'grey', greyTier: 'T1' }), 2026, flags)).toBe(0.8);
    expect(impactOf(candidate({ id: 'S1', kind: 'grey', greyTier: null }), 2026, flags)).toBe(0.2);
    expect(flags).toEqual([]);
  });

  it('flags too-recent work (younger than 2 years) with impact 0.5', () => {
    const flags: string[] = [];
    expect(impactOf(candidate({ id: 'S1', year: 2025, percentile: 0.1 }), 2026, flags)).toBe(0.5);
    expect(flags).toEqual(['too-recent']);
    expect(impactOf(candidate({ id: 'S1', year: 2024, percentile: 0.1 }), 2026, [])).toBe(0.1);
  });

  it('flags missing impact data', () => {
    const flags: string[] = [];
    expect(impactOf(candidate({ id: 'S1', percentile: null }), 2026, flags)).toBe(0.5);
    expect(flags).toEqual(['no-impact-data']);
  });
});

describe('venueFactor', () => {
  it('reduces preprints and uncurated venues to 0.8', () => {
    const flags: string[] = [];
    expect(venueFactor(candidate({ id: 'S1', workType: 'preprint' }), undefined, flags)).toBe(0.8);
    expect(
      venueFactor(
        candidate({ id: 'S1' }),
        {
          id: 'S1',
          design: 'experimental',
          peerReviewed: false,
          fullText: 'full',
          limitations: null,
        },
        flags,
      ),
    ).toBe(0.8);
    expect(venueFactor(candidate({ id: 'S1', venue: null }), undefined, flags)).toBe(0.8);
    expect(
      venueFactor(
        candidate({
          id: 'S1',
          venue: {
            name: 'x',
            isCore: false,
            isInDoaj: false,
            isSuspectedHijacked: false,
            listed: false,
          },
        }),
        undefined,
        flags,
      ),
    ).toBe(0.8);
    expect(flags).toEqual([
      'not-peer-reviewed',
      'not-peer-reviewed',
      'uncurated-venue',
      'uncurated-venue',
    ]);
    expect(venueFactor(candidate({ id: 'S1' }), undefined, [])).toBe(1);
    expect(venueFactor(candidate({ id: 'S1', kind: 'grey' }), undefined, [])).toBe(1);
  });
});

describe('provisionalDesign', () => {
  it('derives a design before appraisal', () => {
    expect(provisionalDesign(candidate({ id: 'S1', workType: 'review' }))).toBe('synthesis');
    expect(provisionalDesign(candidate({ id: 'S1' }))).toBe('observational');
    expect(provisionalDesign(candidate({ id: 'S1', kind: 'grey', greyTier: 'T1' }))).toBe(
      'consensus',
    );
    expect(provisionalDesign(candidate({ id: 'S1', kind: 'grey', greyTier: 'T2' }))).toBe(
      'observational',
    );
    expect(provisionalDesign(candidate({ id: 'S1', kind: 'grey', greyTier: 'T3' }))).toBe(
      'opinion',
    );
  });
});

describe('scoreCandidate', () => {
  it('computes relevance x (0.45 impact + 0.55 quality)', () => {
    const scored = scoreCandidate(
      candidate({ id: 'S3', percentile: 0.97 }),
      include('S3'),
      {
        id: 'S3',
        design: 'synthesis',
        peerReviewed: true,
        fullText: 'abstract-only',
        limitations: null,
      },
      2026,
    );
    expect(scored).toMatchObject({
      impact: 0.97,
      quality: 1,
      score: 0.987,
      design: 'synthesis',
      flags: ['abstract-only'],
      cite: 'Silva et al. (2018)',
    });
    const peripheral = scoreCandidate(
      candidate({ id: 'S4', percentile: 0.5 }),
      include('S4', 'peripheral'),
      undefined,
      2026,
    );
    expect(peripheral.score).toBe(0.366);
    expect(peripheral.flags).toEqual(['provisional']);
  });

  it('rates conceptual and methodological articles at 0.6', () => {
    const scored = scoreCandidate(
      candidate({ id: 'S5', percentile: 0.9 }),
      include('S5'),
      { id: 'S5', design: 'conceptual', peerReviewed: true, fullText: 'full', limitations: null },
      2026,
    );
    expect(scored).toMatchObject({ quality: 0.6, score: 0.735, design: 'conceptual' });
  });
});

describe('scoreRun', () => {
  it('scores included sources, excludes by rule and sorts', () => {
    const candidates = [
      candidate({ id: 'S1', percentile: 0.2 }),
      candidate({ id: 'S2', percentile: 0.9 }),
      candidate({ id: 'S3', isRetracted: true }),
      candidate({
        id: 'S4',
        venue: {
          name: 'x',
          isCore: false,
          isInDoaj: false,
          isSuspectedHijacked: true,
          listed: false,
        },
      }),
      candidate({ id: 'S5' }),
      candidate({ id: 'S10', percentile: 0.9 }),
    ];
    const screening: ScreeningEntry[] = [
      include('S1'),
      include('S2'),
      include('S3'),
      include('S4'),
      { id: 'S5', decision: 'exclude', stage: 'title', relevance: null, reason: 'off-topic' },
      include('S10'),
    ];
    const report = scoreRun(candidates, screening, new Map(), 2026, '2026-12-08');
    expect(report.sources.map((source) => source.id)).toEqual(['S2', 'S10', 'S1']);
    expect(report.excludedByRule).toEqual([
      { id: 'S3', reason: 'retracted' },
      { id: 'S4', reason: 'suspected-hijacked-venue' },
    ]);
    expect(report.scoringVersion).toBe(2);
  });
});

describe('runScore', () => {
  it('writes scores.json and prints the table', () => {
    const world = createWorld();
    putJson(world, 'run/data/candidates.json', [
      candidate({ id: 'S1' }),
      candidate({ id: 'S2', kind: 'grey', greyTier: 'T1', citedByCount: null }),
    ]);
    putJson(world, 'run/data/screening.json', [include('S1'), include('S2')]);
    expect(runScore(['--run', 'run', '--top', '1'], world.deps)).toBe(0);
    const report = getJson(world, 'run/data/scores.json') as {
      nowYear: number;
      snapshotDate: string;
      sources: unknown[];
    };
    expect(report).toMatchObject({ nowYear: 2026, snapshotDate: '2026-12-08' });
    expect(report.sources).toHaveLength(2);
    const table = world.stdout.join('');
    expect(table).toContain('| ID | Source | Type | Cites (raw) |');
    expect(table.trim().split('\n')).toHaveLength(3);
    runScore(['--run', 'run'], world.deps);
    expect(world.stdout.join('')).toContain('| grey consensus | n/a |');
  });

  it('validates flags and judgement files', () => {
    const world = createWorld();
    expect(() => runScore(['--run', 'run', '--now-year', 'x'], world.deps)).toThrow(/--now-year/);
    putJson(world, 'run/data/screening.json', [{ id: 'S1', decision: 'include', stage: 'title' }]);
    expect(() => runScore(['--run', 'run'], world.deps)).toThrow(/relevance/);
    putJson(world, 'run/data/screening.json', [
      { id: 'S1', decision: 'exclude', stage: 'title', reason: 'meh' },
    ]);
    expect(() => runScore(['--run', 'run'], world.deps)).toThrow(/reason/);
    putJson(world, 'run/data/screening.json', []);
    putJson(world, 'run/data/appraisal.json', [
      { id: 'S1', design: 'synthesis', fullText: 'full' },
    ]);
    expect(() => runScore(['--run', 'run'], world.deps)).toThrow(/peerReviewed is required/);
  });
});
