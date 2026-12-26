import { parseArgs, requireValue } from './args';
import { buildClusters } from './clusters';
import { defaultConfig, parseConfig } from './config';
import { daysBetween, dayOf, isIsoDate, stampOf } from './dates';
import { wordsIn } from './validate-action';

describe('args', () => {
  const spec = { values: ['a'], lists: ['l'], flags: ['f'] };

  it('parses values, repeated lists and flags', () => {
    const parsed = parseArgs(['--a', '1', '--a', '2', '--l', 'x', '--l', 'y', '--f'], spec);
    expect(parsed.values.a).toBe('2');
    expect(parsed.lists.l).toEqual(['x', 'y']);
    expect(parsed.flags.has('f')).toBe(true);
    expect(requireValue(parsed, 'a')).toBe('2');
  });

  it.each([[['--z']], [['x']], [['--a']], [['--a', '--f']]])('rejects %j', (argv) => {
    expect(() => parseArgs(argv, spec)).toThrow();
  });

  it('requires a value', () => {
    expect(() => requireValue(parseArgs([], spec), 'a')).toThrow('--a is required');
  });
});

describe('config', () => {
  it('has generic defaults', () => {
    expect(defaultConfig()).toMatchObject({
      cluster_by: ['support_group', 'type', 'resource'],
      urgency_days: null,
      detail_top: 3,
      max_effort_days: null,
    });
  });

  it('merges the given keys over the defaults', () => {
    const config = parseConfig(
      {
        cluster_by: ['resource'],
        urgency_days: 7,
        detail_top: 0,
        max_rows: 10,
        max_effort_days: 5,
        word_caps: { description: 50 },
        sensitive_types: ['a'],
        how_to_sources: ['the wiki'],
      },
      'c.json',
    );
    expect(config).toMatchObject({ cluster_by: ['resource'], urgency_days: 7, max_effort_days: 5 });
    expect(config.word_caps.description).toBe(50);
    expect(config.word_caps.executive_summary).toBe(49);
    expect(parseConfig({ max_effort_days: null }, 'c.json').max_effort_days).toBeNull();
  });

  it('builds severity aware urgency rules from the window and the overrides (acceptance)', () => {
    expect(defaultConfig().urgency_rules).toMatchObject({
      critical: { now_days: 28, then_days: 42, no_date: 'now' },
      high: { now_days: 28, then_days: 42, no_date: 'now' },
      medium: { now_days: 21, then_days: 35, no_date: 'later' },
      low: { now_days: 7, then_days: 21, no_date: 'later' },
      info: { now_days: 7, then_days: 21, no_date: 'later' },
    });
    const config = parseConfig(
      { urgency_days: 7, urgency_rules: { low: { now_days: 2, no_date: 'then' } } },
      'c.json',
    );
    expect(config.urgency_rules.high).toEqual({ now_days: 7, then_days: 7, no_date: 'now' });
    expect(config.urgency_rules.medium).toEqual({ now_days: 7, then_days: 7, no_date: 'later' });
    expect(config.urgency_rules.low).toEqual({ now_days: 2, then_days: 7, no_date: 'then' });
  });

  it.each([
    [[], 'must be a JSON object'],
    [{ nope: 1 }, 'unknown key nope'],
    [{ cluster_by: [] }, 'must not be empty'],
    [{ cluster_by: 'resource' }, 'cluster_by must be'],
    [{ urgency_days: -1 }, 'urgency_days must be'],
    [{ max_rows: 0 }, 'max_rows must be'],
    [{ max_effort_days: 0 }, 'max_effort_days must be'],
    [{ urgency_rules: 3 }, 'urgency_rules must be an object'],
    [{ urgency_rules: { urgent: {} } }, 'unknown urgency_rules severity urgent'],
    [{ urgency_rules: { low: 3 } }, 'urgency_rules.low must be an object'],
    [{ urgency_rules: { low: { days: 3 } } }, 'unknown urgency_rules.low key days'],
    [{ urgency_rules: { low: { now_days: 'x' } } }, 'now_days must be an integer'],
    [{ urgency_rules: { low: { then_days: -1 } } }, 'then_days must be an integer >= 0'],
    [{ urgency_rules: { low: { no_date: 'soon' } } }, 'no_date must be one of'],
    [{ urgency_rules: { low: { now_days: 30 } } }, 'at most then_days'],
    [{ word_caps: 3 }, 'word_caps must be an object'],
    [{ word_caps: { nope: 3 } }, 'unknown word_caps key nope'],
    [{ word_caps: { description: 0 } }, 'word_caps.description must be'],
  ])('rejects %j', (raw, message) => {
    expect(() => parseConfig(raw, 'c.json')).toThrow(message);
  });
});

describe('dates', () => {
  it('validates and measures', () => {
    expect(isIsoDate('2026-05-04')).toBe(true);
    expect(isIsoDate('2026-13-45')).toBe(false);
    expect(isIsoDate('04/05/2026')).toBe(false);
    expect(dayOf(new Date('2026-05-04T23:59:59Z'))).toBe('2026-05-04');
    expect(stampOf(new Date('2026-05-04T10:11:12Z'))).toBe('20260504101112');
    expect(daysBetween('2026-05-04', '2026-05-25T10:00:00Z')).toBe(21);
    expect(daysBetween('2026-05-04', '2026-05-01')).toBe(-3);
  });
});

describe('clusters', () => {
  const item = (
    key: string,
    record: Record<string, unknown>,
    urgency: 'now' | 'then' | 'later',
  ) => ({
    ref: { producer: 'p', key },
    record: { key, title: key, ...record },
    urgency,
  });

  it('groups by the attributes, ranks and marks the detail top', () => {
    const { clusters, clusterOf } = buildClusters(
      [
        item('1', { support_group: 'A', resource: 'x', target_date: '2026-06-01' }, 'later'),
        item('2', { support_group: 'A', resource: 'x', target_date: '2026-05-01' }, 'then'),
        item('3', { support_group: 'B', resource: 'y' }, 'later'),
        item('4', { support_group: 'B', resource: 'z' }, 'now'),
        item('5', { resource: 3 }, 'later'),
      ],
      ['support_group', 'resource'],
      2,
    );
    expect(
      clusters.map((cluster) => [cluster.id, cluster.urgency, cluster.suggested_detail]),
    ).toEqual([
      ['b-z', 'now', true],
      ['a-x', 'then', true],
      ['3', 'later', false],
      ['b-y', 'later', false],
    ]);
    expect(clusters[2].label).toBe('3');
    expect(clusterOf.get('p:2')).toBe('a-x');
  });

  it('labels an empty group and avoids id collisions', () => {
    const { clusters } = buildClusters(
      [
        item('1', {}, 'later'),
        item('2', { type: 'a b' }, 'later'),
        item('3', { type: 'a-b' }, 'later'),
      ],
      ['type'],
      3,
    );
    expect(clusters.map((cluster) => cluster.id).sort()).toEqual(['a-b', 'a-b-2', 'cluster']);
    expect(clusters.find((cluster) => cluster.id === 'cluster')?.label).toBe('all findings');
  });
});

describe('wordsIn', () => {
  it('sums the words of every text in a value', () => {
    expect(wordsIn({ a: 'one two', b: ['three', { c: 'four five' }], d: 5 })).toBe(5);
    expect(wordsIn(undefined)).toBe(0);
  });
});
