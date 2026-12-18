import { createWorld, field } from './world_mock';
import { workItemCommentCreate, workItemCreate, workItemUpdate } from './work-item-handlers';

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
