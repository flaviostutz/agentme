import { runPlan } from './plan-command';
import { runResync } from './resync';
import { createWorld, fixture, jsonAt } from './world_mock';
import type { World } from './world_mock';

const BACKLOG = 'https://dev.example.invalid/example-org/Platform%20Backlog';
const OTHER = 'https://dev.example.invalid/example-org/Other';

type Listed = {
  id: number;
  rev?: number;
  title?: string;
  tags?: string[];
  url?: string;
  description?: string;
};
type Out = {
  matched: { key: string; id: number; how: string }[];
  proposals: { key: string; reason: string; ids: number[] }[];
  notFound: string[];
  warnings: string[];
};

const item = (entry: Listed): Record<string, unknown> => ({
  rev: 1,
  title: 'unrelated',
  tags: [],
  url: `${BACKLOG}/_workitems/edit/${entry.id}`,
  ...entry,
});

const list = (items: Listed[], extra: Record<string, unknown> = {}): string =>
  JSON.stringify({
    sinceDays: 30,
    count: items.length,
    truncated: false,
    workItems: items.map((entry) => item(entry)),
    ...extra,
  });

const A1 = { title: 'Renew the payments certificate' };
const TAGS_A1 = ['a-1', 'Propose-Actions'];

const setup = async (): Promise<World> => {
  const w = createWorld({ '/a.json': fixture('actions.json'), '/c.json': fixture('config.json') });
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
    ],
    w.deps,
  );
  w.stdout.length = 0;
  return w;
};

const resync = async (w: World, lists: string[], ...flags: string[]): Promise<number> => {
  for (const [index, text] of lists.entries()) w.files.set(`/l${index}.json`, text);
  const code = await runResync(
    [
      '--plan',
      '/r/.work/plan.json',
      ...lists.flatMap((_, index) => ['--work-items', `/l${index}.json`]),
      '--out-dir',
      '/r',
      ...flags,
    ],
    w.deps,
  );
  return code;
};

const out = (w: World): Out => JSON.parse(w.stdout.join('')) as Out;

describe('resync with a marker tag', () => {
  const markedSetup = async (): Promise<World> => {
    const config = { ...(JSON.parse(fixture('config.json')) as object), marker_tag: 'my marker' };
    const w = createWorld({
      '/a.json': fixture('actions.json'),
      '/c.json': JSON.stringify(config),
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
      ],
      w.deps,
    );
    w.stdout.length = 0;
    return w;
  };

  const marked = (key: string, id: number, extra: Partial<Listed> = {}): Listed => ({
    id,
    tags: ['My-Skill', 'My Marker'],
    description: `<ul><li>Action key: ${key}</li><li>Findings: x</li></ul>`,
    ...extra,
  });

  it('maps by the marker tag and the footer action key, and ignores the action key tags', async () => {
    const w = await markedSetup();
    const code = await resync(w, [
      list([
        marked('A-1', 7, { title: 'x' }),
        marked('A-1', 9, { tags: ['a-1', 'propose-actions'] }),
        marked('A-2', 10, { description: '<p>Action key: A-22</p>' }),
      ]),
    ]);
    expect(code).toBe(0);
    expect(out(w).matched).toEqual([{ key: 'A-1', id: 7, how: 'tag' }]);
    expect(out(w).notFound).toEqual(['A-2']);
  });
});

describe('resync', () => {
  it('maps by action key and generator tags, case-insensitively, and reports what is not found', async () => {
    const w = await setup();
    expect(await resync(w, [list([{ id: 7, ...A1, tags: TAGS_A1, rev: 4 }])])).toBe(0);
    expect(out(w).matched).toEqual([{ key: 'A-1', id: 7, how: 'tag' }]);
    expect(out(w).notFound).toEqual(['A-2']);
    expect(w.files.get('/r/resync-chat.md')).toContain('Window: last 30 days, 1 work items read');
    expect(w.files.get('/r/resync-chat.md')).toContain('not found');
    expect(out(w).warnings.join('\n')).toContain('duplicates may be created');
    expect(jsonAt<{ records: unknown[] }>(w, '/r/resynced.json').records).toHaveLength(1);
  });

  it('only proposes a title match without the tag and applies it with the per-item yes', async () => {
    const w = await setup();
    const text = list([{ id: 8, ...A1, tags: ['other'] }]);
    await resync(w, [text]);
    expect(out(w).proposals).toEqual([{ key: 'A-1', reason: 'title only', ids: [8] }]);
    expect(out(w).matched).toEqual([]);
    w.stdout.length = 0;
    await resync(w, [text], '--accept', 'A-1=8');
    expect(out(w).matched).toEqual([{ key: 'A-1', id: 8, how: 'accepted' }]);
  });

  it('proposes when several work items carry the tags and ignores other backlogs', async () => {
    const w = await setup();
    await resync(w, [
      list([
        { id: 9, tags: TAGS_A1 },
        { id: 10, tags: TAGS_A1 },
        { id: 11, tags: TAGS_A1, url: `${OTHER}/_workitems/edit/11` },
      ]),
    ]);
    expect(out(w).proposals).toEqual([{ key: 'A-1', reason: 'several tagged', ids: [9, 10] }]);
  });

  it('reads several lists and warns when one was truncated', async () => {
    const w = await setup();
    await resync(w, [
      list([{ id: 7, tags: TAGS_A1 }], { sinceDays: 90 }),
      list([{ id: 12, tags: ['a-2', 'propose-actions'] }], { truncated: true, sinceDays: 7 }),
    ]);
    expect(out(w).matched.map((entry) => entry.key)).toEqual(['A-1', 'A-2']);
    expect(out(w).warnings.join('\n')).toContain('truncated');
    expect(w.files.get('/r/resync-chat.md')).toContain('last 7 days');
  });

  it('exits 2 for a bad accept, an unknown key, a work item outside the matches or one mapped twice', async () => {
    const w = await setup();
    const text = list([{ id: 8, ...A1 }]);
    await expect(resync(w, [text], '--accept', 'A-1')).rejects.toMatchObject({ code: 2 });
    await expect(resync(w, [text], '--accept', 'A-1=x')).rejects.toMatchObject({ code: 2 });
    await expect(resync(w, [text], '--accept', 'Z-1=8')).rejects.toMatchObject({ code: 2 });
    await expect(resync(w, [text], '--accept', 'A-1=99')).rejects.toMatchObject({ code: 2 });
    const twice = list([{ id: 8, title: 'x', tags: ['a-1', 'a-2', 'propose-actions'] }]);
    await expect(resync(w, [twice])).rejects.toMatchObject({ code: 2 });
  });

  it('exits 2 for missing or invalid input files', async () => {
    const w = await setup();
    await expect(
      runResync(['--plan', '/r/.work/plan.json', '--out-dir', '/r'], w.deps),
    ).rejects.toMatchObject({ code: 2 });
    await expect(resync(w, ['not json'])).rejects.toMatchObject({ code: 2 });
    await expect(resync(w, ['{"workItems":[{"id":"x"}]}'])).rejects.toMatchObject({ code: 2 });
    await expect(resync(w, [list([])], '--generated-at', 'x')).rejects.toMatchObject({ code: 2 });
  });
});
