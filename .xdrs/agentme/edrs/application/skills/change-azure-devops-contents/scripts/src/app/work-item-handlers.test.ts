import { createWorld, field } from './world_mock';
import {
  workItemCommentCreate,
  workItemCreate,
  workItemUpdate,
  workItemUpsert,
} from './work-item-handlers';

const workItemUrl = 'https://dev.azure.com/acme/My%20Proj/_workitems/edit/5';
const existing = (over: Record<string, unknown> = {}) => ({
  id: 5,
  rev: 4,
  fields: { 'System.Title': 'Old', 'System.Description': '<p>old</p>', ...over },
});

describe('workItemCommentCreate', () => {
  it('adds the comment as HTML on the preview API and reads it back', async () => {
    const world = createWorld();
    const result = await workItemCommentCreate({ workItemUrl, body: 'hello' }, world.deps);
    expect(result).toEqual({
      status: 'verified',
      url: 'https://dev.azure.com/acme/My%20Proj/_workitems/edit/5',
    });
    expect(world.bodies).toEqual([{ text: '<p>hello</p>' }]);
    expect(world.calls[0]?.join(' ')).toContain('api-version=7.1-preview.4');
  });

  it('is idempotent and tolerant of HTML re-formatting', async () => {
    const world = createWorld({ workItemComments: [{ id: 1, text: '<div>hello</div>' }] });
    expect(
      await field(workItemCommentCreate({ workItemUrl, body: 'hello' }, world.deps), 'status'),
    ).toBe('already-present');
    expect(world.bodies).toEqual([]);
  });

  it('reports a dropped write and a missing converter', async () => {
    expect(
      await field(
        workItemCommentCreate({ workItemUrl, body: 'x' }, createWorld({ dropWrites: true }).deps),
        'status',
      ),
    ).toBe('error');
    await expect(
      workItemCommentCreate({ workItemUrl, body: 'x' }, createWorld({ markdown: 'missing' }).deps),
    ).rejects.toThrow(/pandoc/);
  });
});

describe('workItemUpdate', () => {
  it('patches with a rev test operation and the json-patch content type', async () => {
    const world = createWorld({ workItems: [existing()] });
    const result = await workItemUpdate(
      { workItemUrl, expectedRev: 4, title: 'New', body: 'new' },
      world.deps,
    );
    expect(result).toMatchObject({ status: 'verified', rev: 5 });
    expect(world.bodies[0]).toEqual([
      { op: 'test', path: '/rev', value: 4 },
      { op: 'add', path: '/fields/System.Title', value: 'New' },
      { op: 'add', path: '/fields/System.Description', value: '<p>new</p>' },
    ]);
    expect(world.headers).toEqual(['Content-Type=application/json-patch+json']);
  });

  it('supports another body field and title only', async () => {
    const world = createWorld({ workItems: [existing()] });
    await workItemUpdate(
      { workItemUrl, expectedRev: '4', body: 'steps', bodyField: 'Microsoft.VSTS.TCM.ReproSteps' },
      world.deps,
    );
    expect(world.workItems[0]?.fields['Microsoft.VSTS.TCM.ReproSteps']).toBe('<p>steps</p>');
    await workItemUpdate({ workItemUrl, expectedRev: 5, title: 'T' }, world.deps);
    expect(world.workItems[0]?.fields['System.Title']).toBe('T');
  });

  it('refuses stale writes without patching', async () => {
    const world = createWorld({ workItems: [existing()] });
    const result = await workItemUpdate({ workItemUrl, expectedRev: 3, title: 'New' }, world.deps);
    expect(result.status).toBe('error');
    expect(String(result['error'])).toMatch(/^stale:/);
    expect(world.bodies).toEqual([]);
  });

  it('is idempotent when content already matches', async () => {
    const world = createWorld({ workItems: [existing()] });
    expect(
      await field(
        workItemUpdate({ workItemUrl, expectedRev: 4, title: 'Old', body: 'old' }, world.deps),
        'status',
      ),
    ).toBe('already-present');
  });

  it('reports dropped writes and validates input', async () => {
    const world = createWorld({ workItems: [existing()], dropWrites: true });
    expect(
      await field(
        workItemUpdate({ workItemUrl, expectedRev: 4, title: 'New' }, world.deps),
        'status',
      ),
    ).toBe('error');
    await expect(
      workItemUpdate({ workItemUrl, expectedRev: 'x', title: 'a' }, world.deps),
    ).rejects.toThrow(/expectedRev/);
    await expect(workItemUpdate({ workItemUrl, expectedRev: 4 }, world.deps)).rejects.toThrow(
      /title or body/,
    );
    await expect(
      workItemUpdate({ workItemUrl, expectedRev: 4, title: '' }, world.deps),
    ).rejects.toThrow(/non-empty/);
    await expect(
      workItemUpdate({ workItemUrl, expectedRev: 4, title: 'a' }, createWorld().deps),
    ).rejects.toThrow(/does not exist/);
  });
});

describe('workItemCreate', () => {
  const item = {
    workItemUrl,
    type: 'User Story',
    title: "It's new",
    body: 'b',
    areaPath: 'P\\A',
    iterationPath: 'P\\I',
  };

  it('creates the item with type, paths and json-patch, then reads it back', async () => {
    const world = createWorld();
    const result = await workItemCreate(item, world.deps);
    expect(result).toMatchObject({
      status: 'verified',
      id: 900,
      url: 'https://dev.azure.com/acme/My%20Proj/_workitems/edit/900',
    });
    expect(world.calls.some((call) => call.join(' ').includes('/workitems/$User%20Story'))).toBe(
      true,
    );
    expect(world.workItems[0]?.fields).toMatchObject({
      'System.AreaPath': 'P\\A',
      'System.IterationPath': 'P\\I',
    });
  });

  it('dedupes by exact title through WIQL with escaped quotes', async () => {
    const world = createWorld({ workItems: [existing({ 'System.Title': "It's new" })] });
    expect(await workItemCreate(item, world.deps)).toMatchObject({
      status: 'already-present',
      id: 5,
    });
    const { query } = world.bodies[0] as { query: string };
    expect(query).toContain("'It''s new'");
  });

  it('works without paths and reports dropped writes', async () => {
    const world = createWorld();
    await workItemCreate({ workItemUrl, type: 'Task', title: 'x', body: 'b' }, world.deps);
    expect(Object.keys(world.workItems[0]?.fields ?? {})).not.toContain('System.AreaPath');
    expect(
      await field(workItemCreate(item, createWorld({ dropWrites: true }).deps), 'status'),
    ).toBe('error');
  });
});

// Rewrites the body of every GET the fake service answers, to simulate a different server response.
const tamperReads = (
  world: ReturnType<typeof createWorld>,
  rewrite: (out: string) => string,
): void => {
  const original = world.deps.az.run;
  world.deps.az = {
    run: async (args): Promise<string> => {
      const out = await original(args);
      return args.includes('GET') ? rewrite(out) : out;
    },
  };
};

describe('workItemUpsert', () => {
  const projectUrl = 'https://dev.azure.com/acme/My%20Proj';
  const create = {
    projectUrl,
    type: 'Task',
    title: 'Same title',
    description: 'd',
    tags: ['generated', 'plan-1'],
    areaPath: 'P\\A',
    iterationPath: 'P\\I',
  };

  it('creates with tags, paths and no title dedup (acceptance)', async () => {
    const world = createWorld({ workItems: [existing({ 'System.Title': 'Same title' })] });
    const result = await workItemUpsert(create, world.deps);
    expect(result).toEqual({
      status: 'verified',
      id: 901,
      rev: 1,
      url: 'https://dev.azure.com/acme/My%20Proj/_workitems/edit/901',
    });
    expect(world.workItems[1]?.fields).toMatchObject({
      'System.Title': 'Same title',
      'System.Description': '<p>d</p>',
      'System.Tags': 'generated; plan-1',
      'System.AreaPath': 'P\\A',
      'System.IterationPath': 'P\\I',
    });
    expect(world.bodies.some((body) => JSON.stringify(body).includes('wiql'))).toBe(false);
    expect(world.calls.some((call) => call.join(' ').includes('/wit/wiql'))).toBe(false);
  });

  it('creates from a work item anchor and a joined tag string', async () => {
    const world = createWorld();
    const result = await workItemUpsert(
      {
        workItemUrl,
        type: 'Bug',
        title: 't',
        tags: 'a; B;a',
        bodyField: 'Microsoft.VSTS.TCM.ReproSteps',
        body: 'x',
      },
      world.deps,
    );
    expect(result['status']).toBe('verified');
    expect(world.workItems[0]?.fields).toMatchObject({
      'System.Tags': 'a; B',
      'Microsoft.VSTS.TCM.ReproSteps': '<p>x</p>',
    });
  });

  it('updates with the rev test and keeps tags added by people', async () => {
    const world = createWorld({
      workItems: [existing({ 'System.Tags': 'human; generated' })],
    });
    const result = await workItemUpsert(
      {
        workItemUrl,
        expectedRev: 4,
        title: 'New',
        tags: ['generated', 'plan-2'],
        areaPath: 'P\\A',
      },
      world.deps,
    );
    expect(result).toMatchObject({ status: 'verified', id: 5, rev: 5 });
    expect(world.bodies[0]).toEqual([
      { op: 'test', path: '/rev', value: 4 },
      { op: 'add', path: '/fields/System.Title', value: 'New' },
      { op: 'add', path: '/fields/System.Tags', value: 'human; generated; plan-2' },
      { op: 'add', path: '/fields/System.AreaPath', value: 'P\\A' },
    ]);
    expect(world.headers).toEqual(['Content-Type=application/json-patch+json']);
  });

  it('writes the priority as a number on create and update', async () => {
    const world = createWorld({ workItems: [existing({ 'Microsoft.VSTS.Common.Priority': 3 })] });
    await workItemUpsert({ ...create, priority: 1 }, world.deps);
    expect(world.workItems[1]?.fields).toMatchObject({ 'Microsoft.VSTS.Common.Priority': 1 });
    const result = await workItemUpsert({ workItemUrl, expectedRev: 4, priority: 2 }, world.deps);
    expect(result).toMatchObject({ status: 'verified', id: 5 });
    expect(world.bodies.at(-1)).toContainEqual({
      op: 'add',
      path: '/fields/Microsoft.VSTS.Common.Priority',
      value: 2,
    });
    const same = await workItemUpsert({ workItemUrl, expectedRev: 5, priority: 2 }, world.deps);
    expect(same).toMatchObject({ status: 'already-present' });
  });

  it('creates a child of the parent work item and reads the link back (acceptance)', async () => {
    const world = createWorld();
    const result = await workItemUpsert({ ...create, parentId: 77 }, world.deps);
    expect(result).toMatchObject({ status: 'verified', id: 900 });
    expect(world.bodies[0]).toContainEqual({
      op: 'add',
      path: '/relations/-',
      value: {
        rel: 'System.LinkTypes.Hierarchy-Reverse',
        url: 'https://dev.azure.com/acme/_apis/wit/workItems/77',
      },
    });
    expect(world.calls.some((call) => call.join(' ').includes('$expand=relations'))).toBe(true);
  });

  it('accepts the parent as the System.Parent field on read-back', async () => {
    const world = createWorld();
    tamperReads(world, (out) => out.replace('"fields":{', '"fields":{"System.Parent":77,'));
    const result = await workItemUpsert({ ...create, parentId: 77 }, world.deps);
    expect(result).toMatchObject({ status: 'verified' });
  });

  it('reports a missing parent link on read-back as an error (model doubt)', async () => {
    const world = createWorld();
    tamperReads(world, (out) => out.replace(/"relations":\[[^\]]*\],?/, ''));
    const result = await workItemUpsert({ ...create, parentId: 77 }, world.deps);
    expect(result).toMatchObject({ status: 'error', id: 900 });
  });

  it('ignores parentId on update and rejects invalid ids on create (edge case)', async () => {
    const world = createWorld({ workItems: [existing()] });
    await workItemUpsert({ workItemUrl, expectedRev: 4, title: 'New', parentId: 77 }, world.deps);
    expect(JSON.stringify(world.bodies)).not.toContain('relations');
    for (const parentId of [0, -1, 1.5, '7']) {
      await expect(workItemUpsert({ ...create, parentId }, world.deps)).rejects.toThrow(
        'parentId must be a positive integer',
      );
    }
  });

  it('reports stale with the current rev and writes nothing (side-effect / isolation)', async () => {
    const world = createWorld({ workItems: [existing()] });
    const result = await workItemUpsert({ workItemUrl, expectedRev: 3, title: 'New' }, world.deps);
    expect(result).toMatchObject({ status: 'error', rev: 4, id: 5 });
    expect(String(result['error'])).toMatch(/^stale:.*rev is 4, expected 3/);
    expect(world.bodies).toEqual([]);
  });

  it('is idempotent when everything already matches, even for another tag case', async () => {
    const world = createWorld({
      workItems: [
        existing({ 'System.Tags': 'Generated', 'System.AreaPath': 'p\\a', 'System.Title': 'Old' }),
      ],
    });
    const result = await workItemUpsert(
      {
        workItemUrl,
        expectedRev: 1,
        title: 'Old',
        description: 'old',
        tags: ['generated'],
        areaPath: 'P\\A',
      },
      world.deps,
    );
    expect(result).toMatchObject({ status: 'already-present', rev: 4 });
    expect(world.bodies).toEqual([]);
  });

  it('reports dropped writes on create and update', async () => {
    expect(
      await field(workItemUpsert(create, createWorld({ dropWrites: true }).deps), 'status'),
    ).toBe('error');
    const world = createWorld({ workItems: [existing()], dropWrites: true });
    expect(
      await field(
        workItemUpsert({ workItemUrl, expectedRev: 4, title: 'New' }, world.deps),
        'status',
      ),
    ).toBe('error');
  });

  it('validates the item (adversarial/invalid)', async () => {
    const { deps } = createWorld({ workItems: [existing()] });
    await expect(
      workItemUpsert({ workItemUrl, expectedRev: 'x', title: 'a' }, deps),
    ).rejects.toThrow(/expectedRev/);
    await expect(workItemUpsert({ expectedRev: 4, title: 'a' }, deps)).rejects.toThrow(
      /workItemUrl/,
    );
    await expect(workItemUpsert({ workItemUrl, expectedRev: 4 }, deps)).rejects.toThrow(
      /at least one of/,
    );
    await expect(
      workItemUpsert({ workItemUrl, expectedRev: 4, priority: 'high' }, deps),
    ).rejects.toThrow(/priority must be a positive integer/);
    await expect(workItemUpsert({ type: 'Task', title: 'a' }, deps)).rejects.toThrow(/projectUrl/);
    await expect(workItemUpsert({ projectUrl, title: 'a' }, deps)).rejects.toThrow(/type/);
    await expect(
      workItemUpsert({ projectUrl, type: 'Task', title: 'a', tags: [';'] }, deps),
    ).rejects.toThrow(/tags/);
    await expect(
      workItemUpsert({ projectUrl, type: 'Task', title: 'a', tags: 3 }, deps),
    ).rejects.toThrow(/tags/);
    await expect(
      workItemUpsert({ projectUrl: 'https://example.invalid/x', type: 'Task', title: 'a' }, deps),
    ).rejects.toThrow(/project URL/);
    await expect(
      workItemUpsert(
        { projectUrl, type: 'Task', title: 'a', description: 'x' },
        createWorld({ markdown: 'missing' }).deps,
      ),
    ).rejects.toThrow(/pandoc/);
  });
});
