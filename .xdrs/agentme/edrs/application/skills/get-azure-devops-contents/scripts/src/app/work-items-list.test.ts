import { createWorld } from './world_mock';
import { runWorkItemsList } from './work-items-list';

const PROJECT = 'https://dev.azure.com/contoso/My%20Proj';

const item = (id: number, fields: Record<string, unknown>) => ({
  id,
  rev: id + 1,
  fields: { 'System.Title': `T${id}`, ...fields },
});

const items = [
  item(1, { 'System.ChangedDate': '2026-05-01T00:00:00Z', 'System.Tags': 'generated; plan-1' }),
  item(2, { 'System.ChangedDate': '2026-05-03T00:00:00Z', 'System.Tags': 'generated-old' }),
  item(3, { 'System.ChangedDate': '2026-05-02T00:00:00Z' }),
];

type Seen = { wiql: { query: string; uri: string }[]; gets: string[] };

const emptySeen = (): Seen => ({ wiql: [], gets: [] });

const worldFor = (ids: number[], seen: Seen = emptySeen()) =>
  createWorld({
    az: (args) => {
      const uri = args[args.indexOf('--uri') + 1] ?? '';
      if (args.includes('POST')) {
        const body = JSON.parse(args[args.indexOf('--body') + 1] ?? '{}') as { query: string };
        seen.wiql.push({ query: body.query, uri });
        return JSON.stringify({ workItems: ids.map((id) => ({ id })) });
      }
      seen.gets.push(uri);
      const wanted = new URL(uri).searchParams.get('ids')?.split(',').map(Number) ?? [];
      return JSON.stringify({ value: items.filter((entry) => wanted.includes(entry.id)) });
    },
  });

const output = (world: ReturnType<typeof createWorld>): Record<string, any> =>
  JSON.parse(world.stdout.join('')) as Record<string, any>;

describe('runWorkItemsList', () => {
  it('queries the last 30 days by default and prints id, rev, title, tags, url and dates (acceptance)', async () => {
    const seen: Seen = { wiql: [], gets: [] };
    const world = worldFor([2, 3, 1], seen);
    expect(await runWorkItemsList(['--project-url', PROJECT], world.deps)).toBe(0);
    const result = output(world);
    expect(seen.wiql[0]?.query).toBe(
      'SELECT [System.Id] FROM WorkItems WHERE [System.TeamProject] = @project AND [System.ChangedDate] >= @Today - 30 ORDER BY [System.ChangedDate] DESC',
    );
    expect(seen.wiql[0]?.uri).toContain(
      'https://dev.azure.com/contoso/My%20Proj/_apis/wit/wiql?$top=201&api-version=7.1',
    );
    expect(result).toMatchObject({
      org: 'contoso',
      project: 'My Proj',
      sinceDays: 30,
      tag: null,
      areaPath: null,
      count: 3,
      truncated: false,
    });
    expect(result['workItems'].map((entry: { id: number }) => entry.id)).toEqual([2, 3, 1]);
    expect(result['workItems'][2]).toEqual({
      id: 1,
      rev: 2,
      type: '',
      title: 'T1',
      state: '',
      tags: ['generated', 'plan-1'],
      description: '',
      url: 'https://dev.azure.com/contoso/My%20Proj/_workitems/edit/1',
      createdDate: '',
      changedDate: '2026-05-01T00:00:00Z',
    });
  });

  it('filters by exact tag, area path and window, escaping quotes', async () => {
    const seen: Seen = { wiql: [], gets: [] };
    const world = worldFor([1, 2], seen);
    await runWorkItemsList(
      [
        '--project-url',
        PROJECT,
        '--since-days',
        '7',
        '--tag',
        'Generated',
        '--area-path',
        "P\\it's",
      ],
      world.deps,
    );
    expect(seen.wiql[0]?.query).toContain('@Today - 7');
    expect(seen.wiql[0]?.query).toContain("[System.AreaPath] UNDER 'P\\it''s'");
    expect(seen.wiql[0]?.query).toContain("[System.Tags] CONTAINS 'Generated'");
    const result = output(world);
    expect(result).toMatchObject({ tag: 'Generated', sinceDays: 7, count: 1 });
    expect(result['workItems'].map((entry: { id: number }) => entry.id)).toEqual([1]);
  });

  it('reads work items in batches of 200 and reports truncation at the limit', async () => {
    const seen: Seen = { wiql: [], gets: [] };
    const ids = Array.from({ length: 4 }, (_, index) => index + 1);
    const world = worldFor(ids, seen);
    await runWorkItemsList(['--project-url', PROJECT, '--limit', '3'], world.deps);
    expect(seen.wiql[0]?.uri).toContain('$top=4');
    expect(seen.gets).toHaveLength(1);
    expect(seen.gets[0]).toContain('ids=1,2,3&fields=System.WorkItemType,');
    expect(output(world)).toMatchObject({ count: 3, truncated: true });
    const many = worldFor(
      Array.from({ length: 450 }, (_, index) => index + 1),
      seen,
    );
    seen.gets.length = 0;
    await runWorkItemsList(['--project-url', PROJECT, '--limit', '450'], many.deps);
    expect(seen.gets).toHaveLength(3);
  });

  it('prints an empty result when nothing was changed (edge case)', async () => {
    const world = createWorld({ az: () => '{}' });
    expect(await runWorkItemsList(['--project-url', PROJECT], world.deps)).toBe(0);
    expect(output(world)).toMatchObject({ count: 0, truncated: false, workItems: [] });
    expect(world.azCalls).toHaveLength(1);
  });

  it('tolerates a batch without value', async () => {
    const world = createWorld({
      az: (args) => (args.includes('POST') ? '{"workItems":[{"id":9}]}' : '{}'),
    });
    await runWorkItemsList(['--project-url', PROJECT], world.deps);
    expect(output(world)['workItems']).toEqual([]);
  });

  it('is read-only: only the WIQL query is a POST, and bad input makes no request (adversarial/invalid)', async () => {
    const world = worldFor([1]);
    await runWorkItemsList(['--project-url', PROJECT], world.deps);
    const methods = world.azCalls.map((call) => call[call.indexOf('--method') + 1]);
    expect(methods).toEqual(['POST', 'GET']);
    const rejected = createWorld();
    for (const argv of [
      [],
      ['--project-url', 'https://dev.azure.com/contoso'],
      ['--project-url', PROJECT, '--since-days', '0'],
      ['--project-url', PROJECT, '--since-days', '366'],
      ['--project-url', PROJECT, '--limit', '1001'],
      ['--project-url', PROJECT, '--tag', 'a;b'],
    ]) {
      await expect(runWorkItemsList(argv, rejected.deps)).rejects.toThrow();
    }
    expect(rejected.azCalls).toEqual([]);
  });

  it('prints help without a request', async () => {
    const world = createWorld();
    expect(await runWorkItemsList(['--help'], world.deps)).toBe(0);
    expect(world.stdout.join('')).toContain('work-items-list --project-url');
    expect(world.azCalls).toEqual([]);
  });
});
