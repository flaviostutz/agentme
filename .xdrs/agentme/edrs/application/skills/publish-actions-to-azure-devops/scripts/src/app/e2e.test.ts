import { runPlan } from './plan-command';
import { runRecord } from './record';
import { runResync } from './resync';
import { createWorld, fixture, goldenOf, jsonAt } from './world_mock';
import type { World } from './world_mock';

const BACKLOG = 'https://dev.example.invalid/example-org/Platform%20Backlog';
const SECRETS = [
  'private-hint-do-not-publish-1234',
  'private-note-do-not-publish-5678',
  'token-found-in-a-private-channel-9999',
  'internal-inventory-export-2026-04',
];

type Json = Record<string, unknown>;

const world = (extra: Record<string, string> = {}): World =>
  createWorld({
    '/w/actions.json': fixture('actions.json'),
    '/w/config.json': fixture('config.json'),
    '/w/upsert.json': fixture('upsert-results-two.json'),
    ...extra,
  });

const plan = async (w: World, dir: string, ...more: string[]): Promise<number> =>
  runPlan(
    ['--actions', '/w/actions.json', '--config', '/w/config.json', '--out-dir', dir, ...more],
    w.deps,
  );

const allText = (w: World): string =>
  [...w.files.entries()]
    .filter(([path]) => path.startsWith('/w/run'))
    .map(([, text]) => text)
    .join('\n') + w.stdout.join('\n');

const actionsWith = (
  change: (file: Json & { records: Json[]; field_meta: Json }) => void,
): string => {
  const file = JSON.parse(fixture('actions.json')) as Json & { records: Json[]; field_meta: Json };
  change(file);
  return JSON.stringify(file);
};

describe('publish: plan -> upsert -> record', () => {
  it('dry-runs without sensitive actions until the per-item yes is given', async () => {
    const w = world();
    expect(await plan(w, '/w/run1')).toBe(0);
    const summary = JSON.parse(w.stdout.join('')) as Json;
    expect(summary.needsItemYes).toEqual(['A-2']);
    expect(summary.counts).toEqual({ create: 1, update: 0, skip: 2, 'resolved-comment': 0 });
    const items = w.files.get('/w/run1/.work/items.json') ?? '';
    expect(items).toContain('"A-1"');
    expect(items).not.toContain('Rotate the exposed access token');
    expect(w.files.get('/w/run1/dry-run-chat.md')).toBe(
      goldenOf('dry-run-chat.md', w.files.get('/w/run1/dry-run-chat.md') ?? ''),
    );
  });

  it('publishes the approved sensitive action and never the clues', async () => {
    const w = world();
    expect(await plan(w, '/w/run1', '--approve-sensitive', 'A-2')).toBe(0);
    const items = w.files.get('/w/run1/.work/items.json') ?? '';
    expect(items).toBe(goldenOf('items.json', items));
    expect(
      await runRecord(
        [
          '--plan',
          '/w/run1/.work/plan.json',
          '--results',
          '/w/upsert.json',
          '--out-dir',
          '/w/run1',
        ],
        w.deps,
      ),
    ).toBe(0);
    const published = w.files.get('/w/run1/published.json') ?? '';
    expect(published).toBe(goldenOf('published.json', published));
    for (const secret of SECRETS) expect(allText(w)).not.toContain(secret);
  });

  it('is a no-op when it runs again with the published.json', async () => {
    const w = world();
    await plan(w, '/w/run1', '--approve-sensitive', 'A-2');
    await runRecord(
      ['--plan', '/w/run1/.work/plan.json', '--results', '/w/upsert.json', '--out-dir', '/w/run1'],
      w.deps,
    );
    w.stdout.length = 0;
    await plan(w, '/w/run2', '--approve-sensitive', 'A-2', '--previous', '/w/run1/published.json');
    expect(jsonAt<Json>(w, '/w/run2/.work/items.json')).toEqual([]);
    expect(
      await runRecord(['--plan', '/w/run2/.work/plan.json', '--out-dir', '/w/run2'], w.deps),
    ).toBe(0);
    const again = jsonAt<{ records: Json[] }>(w, '/w/run2/published.json').records;
    const first = jsonAt<{ records: Json[] }>(w, '/w/run1/published.json').records;
    expect(again).toEqual(first);
  });

  it('updates a changed action with the rev of the previous run and keeps the mapping on a stale conflict', async () => {
    const w = world();
    await plan(w, '/w/run1', '--approve-sensitive', 'A-2');
    await runRecord(
      ['--plan', '/w/run1/.work/plan.json', '--results', '/w/upsert.json', '--out-dir', '/w/run1'],
      w.deps,
    );
    w.files.set(
      '/w/actions.json',
      actionsWith((file) => {
        file.records[0].how_to_test = 'Check the new expiry date twice.';
      }),
    );
    await plan(w, '/w/run2', '--approve-sensitive', 'A-2', '--previous', '/w/run1/published.json');
    const items = jsonAt<Json[]>(w, '/w/run2/.work/items.json');
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({
      workItemUrl: `${BACKLOG}/_workitems/edit/101`,
      expectedRev: 1,
    });
    w.files.set(
      '/w/stale.json',
      JSON.stringify([
        {
          index: 0,
          status: 'error',
          rev: 4,
          error: 'stale: work item #101 is at rev 4, expected 1',
        },
      ]),
    );
    w.stdout.length = 0;
    const code = await runRecord(
      ['--plan', '/w/run2/.work/plan.json', '--results', '/w/stale.json', '--out-dir', '/w/run2'],
      w.deps,
    );
    expect(code).toBe(1);
    const records = jsonAt<{ records: Json[]; warnings: string[] }>(w, '/w/run2/published.json');
    expect(records.records[0]).toMatchObject({
      key: 'A-1',
      result: 'failed',
      work_item_id: 101,
      rev: 1,
    });
    expect(records.warnings.join('\n')).toContain('ask before retrying');
    expect(w.files.get('/w/run2/chat.md')).toContain('failed');
  });

  it('comments on the work item of an action that left the plan', async () => {
    const w = world();
    await plan(w, '/w/run1', '--approve-sensitive', 'A-2');
    await runRecord(
      ['--plan', '/w/run1/.work/plan.json', '--results', '/w/upsert.json', '--out-dir', '/w/run1'],
      w.deps,
    );
    w.files.set(
      '/w/actions.json',
      actionsWith((file) => {
        file.records = file.records.filter((record) => record.key !== 'A-1');
      }),
    );
    await plan(w, '/w/run2', '--approve-sensitive', 'A-2', '--previous', '/w/run1/published.json');
    const comments = jsonAt<{ workItemUrl: string; body: string }[]>(
      w,
      '/w/run2/.work/comments.json',
    );
    expect(comments).toHaveLength(1);
    expect(comments[0]?.workItemUrl).toBe(`${BACKLOG}/_workitems/edit/101`);
    w.files.set(
      '/w/comments-results.json',
      JSON.stringify([{ index: 0, status: 'verified', id: 9001 }]),
    );
    expect(
      await runRecord(
        [
          '--plan',
          '/w/run2/.work/plan.json',
          '--comment-results',
          '/w/comments-results.json',
          '--out-dir',
          '/w/run2',
        ],
        w.deps,
      ),
    ).toBe(0);
    const { records } = jsonAt<{ records: Json[] }>(w, '/w/run2/published.json');
    expect(records.find((record) => record.key === 'A-1')).toMatchObject({
      result: 'resolved-commented',
      work_item_id: 101,
    });
  });

  it('resyncs by tag after a lost published.json and warns about duplicates', async () => {
    const w = world({
      '/w/actions.json': actionsWith((file) => {
        file.field_meta.change = { meaning: 'Change against the previous plan', sensitive: false };
        file.records[0].change = 'unchanged';
      }),
      '/w/list.json': JSON.stringify({
        sinceDays: 30,
        count: 2,
        truncated: false,
        workItems: [
          {
            id: 101,
            rev: 3,
            title: 'Renew the payments certificate',
            tags: ['A-1', 'propose-actions'],
            url: `${BACKLOG}/_workitems/edit/101`,
          },
          {
            id: 55,
            rev: 1,
            title: 'Document the support rota',
            tags: [],
            url: `${BACKLOG}/_workitems/edit/55`,
          },
        ],
      }),
    });
    expect(await plan(w, '/w/run1')).toBe(0);
    expect(
      jsonAt<{ warnings: string[] }>(w, '/w/run1/.work/plan.json').warnings.join('\n'),
    ).toContain('duplicates may be created');
    expect(
      await runResync(
        [
          '--plan',
          '/w/run1/.work/plan.json',
          '--work-items',
          '/w/list.json',
          '--out-dir',
          '/w/run1',
        ],
        w.deps,
      ),
    ).toBe(0);
    const resynced = jsonAt<{ records: Json[]; warnings: string[] }>(w, '/w/run1/resynced.json');
    expect(resynced.records).toEqual([
      expect.objectContaining({
        key: 'A-1',
        result: 'resynced',
        work_item_id: 101,
        rev: 3,
        backlog_url: BACKLOG,
      }),
    ]);
    expect(resynced.warnings.join('\n')).toContain('duplicates may be created');
    expect(w.files.get('/w/run1/resync-chat.md')).toContain('last 30 days');
    await plan(w, '/w/run2', '--previous', '/w/run1/resynced.json');
    expect(jsonAt<Json[]>(w, '/w/run2/.work/items.json')[0]).toMatchObject({
      workItemUrl: `${BACKLOG}/_workitems/edit/101`,
      expectedRev: 3,
    });
  });
});
