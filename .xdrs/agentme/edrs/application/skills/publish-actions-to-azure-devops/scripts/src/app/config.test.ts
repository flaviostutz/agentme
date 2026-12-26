import { parseArgs } from './args';
import {
  destinationOf,
  loadConfig,
  normalizeBacklogUrl,
  parseConfig,
  priorityOf,
  workItemType,
} from './config';
import { createWorld } from './world_mock';

const BACKLOG = 'https://dev.example.invalid/example-org/Platform';
const usage = (action: () => unknown): number => {
  try {
    action();
  } catch (error) {
    return (error as { code: number }).code;
  }
  return 0;
};

describe('parseArgs', () => {
  const spec = { one: 'value', many: 'list' } as const;

  it('reads values and splits repeated list flags', () => {
    const args = parseArgs(['--one', 'a', '--many', 'x,y', '--many', 'z'], spec, 'u');
    expect(args.value('one')).toBe('a');
    expect(args.list('many')).toEqual(['x', 'y', 'z']);
    expect(args.list('one')).toEqual(['a']);
    expect(args.value('missing')).toBeUndefined();
  });

  it.each([[['--other', 'a']], [['stray']], [['--one']], [['--one', '--many', 'x']]])(
    'exits 2 for %j',
    (argv) => {
      expect(usage(() => parseArgs(argv, spec, 'u'))).toBe(2);
    },
  );

  it('requires flags on demand', () => {
    expect(usage(() => parseArgs([], spec, 'u').required('one'))).toBe(2);
    expect(parseArgs(['--one', 'a'], spec, 'u').required('one')).toBe('a');
  });
});

describe('config', () => {
  const row = {
    support_group: 'Platform',
    backlog_url: `${BACKLOG}/`,
    area_path: 'A\\B',
    iteration_path: 'A\\S1',
  };

  it('parses routing rows and normalizes the backlog url', () => {
    const config = parseConfig(JSON.stringify({ work_item_type: 'Bug', routing: [row] }), 'c.json');
    expect(config.routing[0]).toEqual({ ...row, backlog_url: BACKLOG });
    expect(workItemType(config, undefined)).toBe('Bug');
    expect(workItemType(config, 'Issue')).toBe('Issue');
    expect(workItemType({ routing: [] }, undefined)).toBe('Task');
  });

  it.each([
    ['not json'],
    ['[]'],
    [JSON.stringify({ routing: [], extra: 1 })],
    [JSON.stringify({ routing: {} })],
    [JSON.stringify({ routing: ['x'] })],
    [JSON.stringify({ routing: [{ ...row, extra: 1 }] })],
    [JSON.stringify({ routing: [{ support_group: '', backlog_url: BACKLOG }] })],
    [JSON.stringify({ routing: [{ ...row, backlog_url: 'http://dev.example.invalid/o/p' }] })],
    [JSON.stringify({ routing: [{ ...row, backlog_url: 'nope' }] })],
    [JSON.stringify({ routing: [{ ...row, backlog_url: 'https://dev.example.invalid/' }] })],
    [JSON.stringify({ routing: [row, { ...row, support_group: ' platform ' }] })],
    [JSON.stringify({ routing: [], work_item_type: 3 })],
    [JSON.stringify({ routing: [{ ...row, parent_id: 0 }] })],
    [JSON.stringify({ routing: [{ ...row, parent_id: '12' }] })],
    [JSON.stringify({ routing: [{ ...row, parent_id: 1.5 }] })],
    [JSON.stringify({ routing: [], marker_tag: 3 })],
    [JSON.stringify({ routing: [], marker_tag: 'a;b' })],
  ])('exits 2 for %s', (text) => {
    expect(usage(() => parseConfig(text, 'c.json'))).toBe(2);
  });

  it('reads the optional marker_tag', () => {
    expect(parseConfig(JSON.stringify({ routing: [], marker_tag: 'my marker' }), 'c.json')).toEqual(
      { routing: [], marker_tag: 'my marker' },
    );
    expect(parseConfig(JSON.stringify({ routing: [] }), 'c.json')).not.toHaveProperty('marker_tag');
  });

  it('routes with the optional parent_id of the row and leaves it out without one', () => {
    const config = parseConfig(
      JSON.stringify({ routing: [{ ...row, parent_id: 48213 }] }),
      'c.json',
    );
    expect(destinationOf(config, {}, 'Platform')).toMatchObject({ parentId: 48213 });
    const without = parseConfig(JSON.stringify({ routing: [row] }), 'c.json');
    expect(destinationOf(without, {}, 'Platform')).not.toHaveProperty('parentId');
  });

  it('maps the severity to the priority with defaults and overrides', () => {
    const config = parseConfig(
      JSON.stringify({ routing: [], priority_by_severity: { critical: 2 } }),
      'c.json',
    );
    expect(priorityOf(config, 'critical')).toBe(2);
    expect(priorityOf(config, 'high')).toBe(2);
    expect(priorityOf({ routing: [] }, 'medium')).toBe(3);
    expect(priorityOf({ routing: [] }, undefined)).toBeUndefined();
  });

  it.each([
    [{ priority_by_severity: [] }],
    [{ priority_by_severity: { urgent: 1 } }],
    [{ priority_by_severity: { high: 0 } }],
    [{ priority_by_severity: { high: 'x' } }],
  ])('exits 2 for a bad priority map %j', (raw) => {
    expect(usage(() => parseConfig(JSON.stringify({ routing: [], ...raw }), 'c.json'))).toBe(2);
  });

  it('loads a file and treats a missing path as an empty config', async () => {
    const world = createWorld({ '/c.json': JSON.stringify({ routing: [row] }) });
    const config = await loadConfig(world.deps.files, '/c.json');
    expect(config.routing).toHaveLength(1);
    expect(await loadConfig(world.deps.files, undefined)).toEqual({ routing: [] });
  });

  it('routes by support group and lets the flags win', () => {
    const config = parseConfig(JSON.stringify({ routing: [row] }), 'c.json');
    expect(destinationOf(config, {}, ' PLATFORM ')).toEqual({
      backlogUrl: BACKLOG,
      areaPath: 'A\\B',
      iterationPath: 'A\\S1',
    });
    expect(destinationOf(config, { areaPath: 'X', iterationPath: 'Y' }, 'Platform')).toEqual({
      backlogUrl: BACKLOG,
      areaPath: 'X',
      iterationPath: 'Y',
    });
    expect(destinationOf(config, { backlogUrl: `${BACKLOG}-2` }, 'Other')).toEqual({
      backlogUrl: `${BACKLOG}-2`,
    });
    expect(destinationOf(config, {}, undefined)).toBeUndefined();
    expect(normalizeBacklogUrl(`${BACKLOG}?a=1#x`, 'w')).toBe(BACKLOG);
  });
});
