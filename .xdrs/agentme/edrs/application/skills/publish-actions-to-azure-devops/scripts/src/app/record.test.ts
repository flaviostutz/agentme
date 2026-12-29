import { runPlan } from './plan-command';
import { runRecord } from './record';
import { createWorld, fixture, jsonAt } from './world_mock';
import type { World } from './world_mock';

const BACKLOG = 'https://dev.example.invalid/example-org/Platform%20Backlog';
const url = (id: number): string => `${BACKLOG}/_workitems/edit/${id}`;

type Json = Record<string, unknown>;
type Out = { counts: Record<string, number>; failed: Json[]; skipped: Json[]; warnings: string[] };
type Published = { records: Json[]; warnings: string[] };

const published = (records: Json[]): string => {
  const file = JSON.parse(fixture('golden/published.json')) as Json;
  file.records = records;
  return JSON.stringify(file);
};

const planned = async (previous?: string, ...flags: string[]): Promise<World> => {
  const w = createWorld({
    '/a.json': fixture('actions.json'),
    '/c.json': fixture('config.json'),
    ...(previous === undefined ? {} : { '/p.json': previous }),
  });
  await runPlan(
    [
      '--actions',
      '/a.json',
      '--config',
      '/c.json',
      '--out-dir',
      '/r',
      '--approve-sensitive',
      'A-2',
      ...(previous === undefined ? [] : ['--previous', '/p.json']),
      ...flags,
    ],
    w.deps,
  );
  w.stdout.length = 0;
  return w;
};

const record = async (w: World, results?: unknown, ...flags: string[]): Promise<number> => {
  if (results !== undefined) w.files.set('/res.json', JSON.stringify(results));
  return runRecord(
    [
      '--plan',
      '/r/.work/plan.json',
      '--out-dir',
      '/r',
      ...(results === undefined ? [] : ['--results', '/res.json']),
      ...flags,
    ],
    w.deps,
  );
};

const out = (w: World): Out => JSON.parse(w.stdout.join('')) as Out;
const records = (w: World): Json[] => jsonAt<Published>(w, '/r/published.json').records;

describe('record', () => {
  it('lists the actions that were not published with their reason', async () => {
    const w = await planned();
    expect(await record(w)).toBe(0);
    expect(out(w).counts).toMatchObject({ created: 0, skipped: 3 });
    expect(out(w).skipped[0]).toMatchObject({
      key: 'A-1',
      reason: 'not published: the batch was not run',
    });
  });

  it('fails the items without a result or with an error and exits 1', async () => {
    const w = await planned();
    const code = await record(w, [{ index: 0, status: 'error', error: 'TF401 rejected' }]);
    expect(code).toBe(1);
    expect(out(w).failed).toEqual([
      { key: 'A-1', error: 'TF401 rejected' },
      { key: 'A-2', error: 'no result returned for this item' },
    ]);
    expect(w.files.get('/r/chat.md')).toContain('TF401 rejected');
  });

  it('fails a create result that has no work item id or url', async () => {
    const w = await planned();
    expect(
      await record(w, [
        { index: 0, status: 'verified' },
        { index: 1, status: 'verified', id: 3, url: url(3), rev: 1 },
      ]),
    ).toBe(1);
    expect(records(w)[0]).toMatchObject({
      result: 'failed',
      error: expect.stringContaining('no work item id'),
    });
  });

  it('keeps the previous result when an update was already present', async () => {
    const w = await planned(
      published([
        {
          key: 'A-1',
          title: 'A-1',
          work_item_id: 101,
          rev: 2,
          url: url(101),
          backlog_url: BACKLOG,
          result: 'resynced',
          payload_hash: 'old',
        },
      ]),
    );
    expect(
      await record(w, [
        { index: 0, status: 'already-present', id: 101, url: url(101), rev: 2 },
        { index: 1, status: 'verified', id: 102, url: url(102), rev: 1 },
      ]),
    ).toBe(0);
    expect(records(w)[0]).toMatchObject({ key: 'A-1', result: 'resynced', rev: 2 });
    expect(records(w)[0]?.payload_hash).not.toBe('old');
  });

  it('records an update with the new rev and a failure that keeps the mapping', async () => {
    const w = await planned(
      published([
        {
          key: 'A-1',
          title: 'A-1',
          work_item_id: 101,
          rev: 2,
          url: url(101),
          backlog_url: BACKLOG,
          result: 'created',
          payload_hash: 'old',
        },
        {
          key: 'A-2',
          title: 'A-2',
          work_item_id: 102,
          rev: 5,
          url: url(102),
          backlog_url: BACKLOG,
          result: 'created',
          payload_hash: 'old',
        },
      ]),
    );
    expect(
      await record(w, [
        { index: 0, status: 'verified', id: 101, url: url(101), rev: 3 },
        { index: 1, status: 'error', error: 'stale: now rev 7', rev: 7 },
      ]),
    ).toBe(1);
    expect(records(w)[0]).toMatchObject({ result: 'updated', rev: 3 });
    expect(records(w)[1]).toMatchObject({ result: 'failed', work_item_id: 102, rev: 5 });
    expect(jsonAt<Published>(w, '/r/published.json').warnings.join('\n')).toContain('now rev 7');
  });

  it('carries the previous record of a skipped action and notes the reason', async () => {
    const w = await planned(
      published([
        {
          key: 'A-1',
          title: 'A-1',
          work_item_id: 101,
          rev: 2,
          url: url(101),
          backlog_url: BACKLOG,
          result: 'created',
          payload_hash: 'old',
        },
      ]),
      '--exclude',
      'A-1',
    );
    expect(
      await record(w, [{ index: 0, status: 'verified', id: 102, url: url(102), rev: 1 }]),
    ).toBe(0);
    expect(records(w)[0]).toMatchObject({
      key: 'A-1',
      work_item_id: 101,
      reason: 'excluded by the user',
    });
  });

  it('rejects files that are not what the scripts print', async () => {
    const w = await planned();
    await expect(record(w, [{ index: 'x' }])).rejects.toMatchObject({ code: 2 });
    await expect(record(w, { not: 'a list' })).rejects.toMatchObject({ code: 2 });
    await expect(record(w, [], '--generated-at', 'yesterday')).rejects.toMatchObject({ code: 2 });
    w.files.set('/res.json', 'not json');
    await expect(record(w, undefined, '--results', '/res.json')).rejects.toMatchObject({ code: 2 });
    w.files.set('/r/.work/plan.json', '{"schema":"other"}');
    await expect(record(w, [])).rejects.toMatchObject({ code: 2 });
  });

  it('truncates the chat table at the row cap and keeps the report whole', async () => {
    const raw = JSON.parse(fixture('actions.json')) as { records: Json[] };
    raw.records = Array.from({ length: 35 }, (_, index) => ({
      key: `B-${index}`,
      title: `Action ${index}`,
      support_group: 'Platform',
      findings: [{ producer: 'p', key: `F-${index}` }],
    }));
    const w = createWorld({ '/a.json': JSON.stringify(raw), '/c.json': fixture('config.json') });
    await runPlan(['--actions', '/a.json', '--config', '/c.json', '--out-dir', '/r'], w.deps);
    await record(
      w,
      raw.records.map((_, index) => ({
        index,
        status: 'verified',
        id: index + 1,
        url: url(index + 1),
        rev: 1,
      })),
    );
    expect(w.files.get('/r/chat.md')).toContain('5 more in report.md');
    expect(w.files.get('/r/report.md')).toContain('B-34');
    expect(w.files.get('/r/report.md')).not.toContain('more in report.md');
  });
});
