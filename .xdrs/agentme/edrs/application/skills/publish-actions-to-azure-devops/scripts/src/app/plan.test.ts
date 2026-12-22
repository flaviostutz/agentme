import { runPlan } from './plan-command';
import { createWorld, fixture, jsonAt } from './world_mock';
import type { World } from './world_mock';

const BACKLOG = 'https://dev.example.invalid/example-org/Platform%20Backlog';
const url = (id: number): string => `${BACKLOG}/_workitems/edit/${id}`;

type Json = Record<string, unknown>;
type PlanItem = {
  key: string;
  operation: string;
  reason?: string;
  batch_index?: number;
  needsItemYes: boolean;
  itemYesGiven: boolean;
};
type PlanOut = {
  items: PlanItem[];
  warnings: string[];
  lost_previous: boolean;
  work_item_type: string;
};

const published = (records: Json[]): string => {
  const file = JSON.parse(fixture('golden/published.json')) as Json;
  file.records = records;
  return JSON.stringify(file);
};

const mapped = (key: string, id: number, extra: Json = {}): Json => ({
  key,
  title: key,
  work_item_id: id,
  rev: 2,
  url: url(id),
  backlog_url: BACKLOG,
  result: 'created',
  ...extra,
});

const world = (extra: Record<string, string> = {}): World =>
  createWorld({ '/a.json': fixture('actions.json'), '/c.json': fixture('config.json'), ...extra });

const run = async (w: World, ...flags: string[]): Promise<number> =>
  runPlan(['--actions', '/a.json', '--out-dir', '/r', ...flags], w.deps);

const planOf = (w: World): PlanOut => jsonAt<PlanOut>(w, '/r/.work/plan.json');
const byKey = (out: PlanOut, key: string): PlanItem =>
  out.items.find((item) => item.key === key) as PlanItem;

describe('plan', () => {
  it('needs a backlog url or a config with routing rows', async () => {
    const w = world();
    await expect(run(w)).rejects.toMatchObject({ code: 2 });
    await expect(run(w, '--config', '/c.json', '--bad', 'x')).rejects.toMatchObject({ code: 2 });
  });

  it('routes every action to the backlog url given by flag and sets area, iteration and type', async () => {
    const w = world();
    expect(
      await run(
        w,
        '--backlog-url',
        `${BACKLOG}/`,
        '--area-path',
        'A',
        '--iteration-path',
        'I',
        '--type',
        'Bug',
      ),
    ).toBe(0);
    const out = planOf(w);
    expect(out.work_item_type).toBe('Bug');
    expect(out.items.map((item) => item.operation)).toEqual(['create', 'skip', 'create']);
    expect(jsonAt<Json[]>(w, '/r/.work/items.json')[0]).toMatchObject({
      type: 'Bug',
      areaPath: 'A',
      iterationPath: 'I',
      projectUrl: BACKLOG,
    });
  });

  it('sets the work item priority from the action severity and the config map (acceptance)', async () => {
    const w = world({
      '/c.json': JSON.stringify({ priority_by_severity: { high: 1 } }),
    });
    expect(await run(w, '--backlog-url', BACKLOG, '--config', '/c.json')).toBe(0);
    const items = jsonAt<Json[]>(w, '/r/.work/items.json');
    expect(items.map((item) => item.priority)).toEqual([1, 4]);
  });

  it('skips the excluded actions and rejects unknown keys', async () => {
    const w = world();
    await run(w, '--config', '/c.json', '--exclude', 'A-1');
    expect(byKey(planOf(w), 'A-1')).toMatchObject({
      operation: 'skip',
      reason: 'excluded by the user',
    });
    await expect(run(w, '--config', '/c.json', '--exclude', 'Z-9')).rejects.toMatchObject({
      code: 2,
    });
    await expect(run(w, '--config', '/c.json', '--approve-sensitive', 'Z-9')).rejects.toMatchObject(
      { code: 2 },
    );
  });

  it('gives the sensitive action its own yes flag and numbers the batch items', async () => {
    const w = world();
    await run(w, '--config', '/c.json', '--approve-sensitive', 'A-2');
    const out = planOf(w);
    expect(byKey(out, 'A-2')).toMatchObject({
      operation: 'create',
      needsItemYes: true,
      itemYesGiven: true,
      batch_index: 1,
    });
    expect(byKey(out, 'A-1').batch_index).toBe(0);
  });

  it('blocks an action that copies an omitted attribute into its text', async () => {
    const raw = JSON.parse(fixture('actions.json')) as { records: Json[] };
    raw.records[0].description = 'Do private-hint-do-not-publish-1234 now';
    const w = world({ '/a.json': JSON.stringify(raw) });
    await run(w, '--config', '/c.json');
    expect(byKey(planOf(w), 'A-1').reason).toContain('blocked');
    expect(planOf(w).warnings.join('\n')).toContain('A-1: blocked');
  });

  it('creates again when the work item was commented as resolved or the backlog changed', async () => {
    const w = world({
      '/p.json': published([
        mapped('A-1', 101, { result: 'resolved-commented' }),
        mapped('A-2', 102, { backlog_url: 'https://dev.example.invalid/example-org/Other' }),
      ]),
    });
    await run(w, '--config', '/c.json', '--approve-sensitive', 'A-2', '--previous', '/p.json');
    const out = planOf(w);
    expect(out.items.filter((item) => item.operation === 'create').map((item) => item.key)).toEqual(
      ['A-1', 'A-2'],
    );
    expect(out.warnings.join('\n')).toContain('reappeared');
    expect(out.warnings.join('\n')).toContain('routed to another backlog');
  });

  it('skips unchanged actions and asks to read the work item when the rev is unknown', async () => {
    const w = world({
      '/p.json': published([mapped('A-1', 101, { rev: undefined, payload_hash: 'other' })]),
    });
    await run(w, '--config', '/c.json', '--previous', '/p.json');
    expect(byKey(planOf(w), 'A-1').reason).toContain('read the work item first');
  });

  it('keeps already commented and unmapped previous records out of the batches', async () => {
    const w = world({
      '/p.json': published([
        mapped('R-1', 201, { result: 'resolved-commented' }),
        mapped('R-2', 202),
        { key: 'R-3', title: 'R-3', result: 'skipped', reason: 'excluded by the user' },
      ]),
    });
    await run(w, '--config', '/c.json', '--previous', '/p.json');
    const out = planOf(w);
    expect(byKey(out, 'R-1')).toMatchObject({ operation: 'skip', reason: 'unchanged' });
    expect(byKey(out, 'R-2')).toMatchObject({ operation: 'resolved-comment', batch_index: 0 });
    expect(out.items.some((item) => item.key === 'R-3')).toBe(false);
    expect(jsonAt<Json[]>(w, '/r/.work/comments.json')).toHaveLength(1);
  });

  it('carries the resync warning of the previous file and flags a lost published.json', async () => {
    const w = world();
    const raw = JSON.parse(fixture('actions.json')) as { records: Json[]; field_meta: Json };
    raw.field_meta.change = { meaning: 'Change against the previous plan', sensitive: false };
    raw.records[1].change = 'changed';
    w.files.set('/a.json', JSON.stringify(raw));
    await run(w, '--config', '/c.json');
    expect(planOf(w).lost_previous).toBe(true);
    expect(planOf(w).warnings.join('\n')).toContain('run resync first');
  });

  it('plans an update against the work item of the previous run when the content changed', async () => {
    const w = world({ '/p.json': published([mapped('A-1', 101, { payload_hash: 'old' })]) });
    await run(w, '--config', '/c.json', '--previous', '/p.json');
    expect(byKey(planOf(w), 'A-1').operation).toBe('update');
    expect(w.files.get('/r/dry-run-chat.md')).toContain('update \\#101');
  });

  it('uses the rev read again after a stale conflict and rejects bad --expected-rev values', async () => {
    const w = world({ '/p.json': published([mapped('A-1', 101, { payload_hash: 'old' })]) });
    await run(w, '--config', '/c.json', '--previous', '/p.json', '--expected-rev', 'A-1=7');
    const items = jsonAt<Json[]>(w, '/r/.work/items.json');
    expect(items[0]).toMatchObject({ workItemUrl: url(101), expectedRev: 7 });
    const bad = ['A-1=x', 'Z-9=3', 'A-1'];
    for (const value of bad) {
      await expect(
        run(w, '--config', '/c.json', '--previous', '/p.json', '--expected-rev', value),
      ).rejects.toMatchObject({ code: 2 });
    }
    await expect(run(w, '--config', '/c.json', '--expected-rev', 'A-1=7')).rejects.toMatchObject({
      code: 2,
    });
  });
});
