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

  it('sends the parent of the routing row on creates and says parent unchanged on updates (acceptance)', async () => {
    const config = JSON.stringify({
      routing: [
        { support_group: 'Platform', backlog_url: BACKLOG, parent_id: 48213 },
        { support_group: 'Unrouted team', backlog_url: BACKLOG, parent_id: 48213 },
      ],
    });
    const w = world({
      '/c2.json': config,
      '/p.json': published([mapped('A-1', 101, { payload_hash: 'old' })]),
    });
    await run(w, '--config', '/c2.json', '--previous', '/p.json');
    const items = jsonAt<Json[]>(w, '/r/.work/items.json');
    expect(items.find((item) => item['projectUrl'] !== undefined)).toMatchObject({
      parentId: 48213,
    });
    expect(items.find((item) => item['workItemUrl'] !== undefined)).not.toHaveProperty('parentId');
    const chat = w.files.get('/r/dry-run-chat.md');
    expect(chat).toContain('create (parent \\#48213)');
    expect(chat).toContain('update \\#101 (parent unchanged)');
  });

  it('numbers the items and links each title to the line of its heading in the report (acceptance, rules 08 and 09 of policy 020)', async () => {
    const w = world();
    await run(w, '--config', '/c.json');
    const chat = w.files.get('/r/dry-run-chat.md') ?? '';
    const reportLines = (w.files.get('/r/dry-run.md') ?? '').split('\n');
    const rows = [
      ...chat.matchAll(/^\| (\d+) \| .*?\| \[[^\]]+\]\(\.\.\/r\/dry-run\.md:(\d+)\) \|/gm),
    ];
    expect(rows.length).toBeGreaterThan(0);
    for (const [, number, line] of rows) {
      expect(reportLines[Number(line) - 1]).toMatch(new RegExp(`^### ${number}\\. `));
    }
  });

  it('writes only relative local links: to the repository root in the chat, to its own folder in the report (rule 11 of policy 020)', async () => {
    const w = world();
    await run(w, '--config', '/c.json');
    expect(w.files.get('/r/dry-run-chat.md')).toContain(
      '[chat](../r/dry-run-chat.md) | [report](../r/dry-run.md) | [data](../r/.work/plan.json)',
    );
    expect(w.files.get('/r/dry-run.md')).toContain(
      '[chat](dry-run-chat.md) | [report](dry-run.md) | [data](.work/plan.json)',
    );
  });

  it('sends no parentId without a parent_id in the routing (regression)', async () => {
    const w = world();
    await run(w, '--config', '/c.json');
    expect(JSON.stringify(jsonAt<Json[]>(w, '/r/.work/items.json'))).not.toContain('parentId');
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

  it('uses the section of actions.md as the body and warns when an action is missing from it', async () => {
    const report = [
      '### 🔴 1 - Renew the payments certificate',
      '',
      '**Estimate:** 2d. [AVIT1](https://snow.example.invalid/a) [local](../x.md)',
      '',
    ].join('\n');
    const w = world({ '/report.md': report });
    await run(w, '--config', '/c.json', '--report', '/report.md');
    const [first] = jsonAt<{ description: string }[]>(w, '/r/.work/items.json');
    expect(first?.description).toContain(
      '**Estimate:** 2d. [AVIT1](https://snow.example.invalid/a) local',
    );
    expect(first?.description).toContain('- Action key: A-1');
    expect(planOf(w).warnings.join('\n')).toContain('A-2: not found in the report');
  });

  it('blocks a report section that copies an omitted attribute', async () => {
    const report =
      '### 🔴 1 - Renew the payments certificate\n\nDo private-hint-do-not-publish-1234 now\n';
    const w = world({ '/report.md': report });
    await run(w, '--config', '/c.json', '--report', '/report.md');
    expect(byKey(planOf(w), 'A-1').reason).toContain('blocked');
  });

  it('tags with the skill name and the marker of the config, and keeps the marker in the plan', async () => {
    const config = { ...(JSON.parse(fixture('config.json')) as Json), marker_tag: 'my marker' };
    const w = world({ '/c2.json': JSON.stringify(config) });
    await run(w, '--config', '/c2.json', '--skill-name', 'my-skill');
    const [first] = jsonAt<{ tags: string[] }[]>(w, '/r/.work/items.json');
    expect(first?.tags).toEqual(['my-skill', 'my marker']);
    expect(jsonAt<Json>(w, '/r/.work/plan.json').marker_tag).toBe('my marker');
  });

  it('exits 2 for --skill-name without a marker_tag in the config', async () => {
    const w = world();
    await expect(run(w, '--config', '/c.json', '--skill-name', 'my-skill')).rejects.toMatchObject({
      code: 2,
    });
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

describe('requests to unpublished teams', () => {
  const meta = { meaning: 'x', sensitive: false };

  const split = (edit: (records: Json[]) => void = (): void => undefined): World => {
    const raw = JSON.parse(fixture('actions.json')) as { records: Json[]; field_meta: Json };
    raw.field_meta = { ...raw.field_meta, team_status: meta, kind: meta, depends_on: meta };
    raw.records.push(
      {
        key: 'OWN-1',
        title: 'Rotate the key policy',
        support_group: 'Platform KMS Team',
        team_status: 'proposed',
        kind: 'fix',
        findings: [],
        executive_summary: 'The key policy must change.',
        description: '1. Rotate the <b>key</b> policy',
        affected_elements: [{ element: 'kms-key-1', where: 'policy', change: 'rotate' }],
        how_to_test: 'The policy shows the new rotation.',
        severity: 'high',
        urgency: 'then',
      },
      {
        key: 'CHK-1',
        title: 'Check the key policy change',
        support_group: 'Platform',
        kind: 'monitor',
        depends_on: ['OWN-1'],
        findings: [{ producer: 'example-producer', key: 'F-9' }],
        executive_summary: 'Verify the change.',
        description: '1. Verify the change and deploy',
        severity: 'high',
        urgency: 'then',
      },
    );
    edit(raw.records);
    return world({ '/a.json': JSON.stringify(raw) });
  };

  const itemOf = (w: World, title: string): Json | undefined =>
    jsonAt<Json[]>(w, '/r/.work/items.json').find((item) => item.title === title);

  it('never publishes a proposed team and appends its request to the check task (acceptance)', async () => {
    const w = split();
    await run(w, '--config', '/c.json');
    const out = planOf(w);
    expect(byKey(out, 'OWN-1')).toMatchObject({
      operation: 'skip',
      reason: 'proposed team: not published',
    });
    expect(byKey(out, 'CHK-1').operation).toBe('create');
    const body = String(itemOf(w, 'Check the key policy change')?.description);
    expect(body).toContain('## Request to Platform KMS Team (proposed team, no work item)');
    expect(body).toContain('1. Rotate the');
    expect(body).toContain('kms-key-1');
    expect(body).toContain('How to test: The policy shows the new rotation.');
    expect(out.warnings.join('\n')).not.toContain('not delivered');
  });

  it('appends the request for any unpublished owner, such as a team with no route (integration)', async () => {
    const w = split((records) => {
      const owner = records.find((item) => item.key === 'OWN-1') as Json;
      owner.support_group = 'Unrouted team';
      delete owner.team_status;
    });
    await run(w, '--config', '/c.json');
    expect(byKey(planOf(w), 'OWN-1').reason).toContain('no backlog');
    expect(String(itemOf(w, 'Check the key policy change')?.description)).toContain(
      '## Request to Unrouted team (no work item)',
    );
  });

  it('appends nothing when the owner action is sensitive and warns it is not delivered (security)', async () => {
    const w = split((records) => {
      (records.find((item) => item.key === 'OWN-1') as Json).sensitive = true;
    });
    await run(w, '--config', '/c.json');
    expect(String(itemOf(w, 'Check the key policy change')?.description)).not.toContain(
      'Request to',
    );
    expect(planOf(w).warnings.join('\n')).toContain(
      'OWN-1: the request to Platform KMS Team is not delivered',
    );
  });

  it('warns that the request is not delivered when the check is not published either (gap)', async () => {
    const w = split((records) => {
      (records.find((item) => item.key === 'CHK-1') as Json).support_group = 'Unrouted team';
    });
    await run(w, '--config', '/c.json');
    expect(byKey(planOf(w), 'CHK-1').operation).toBe('skip');
    expect(planOf(w).warnings.join('\n')).toContain(
      'OWN-1: the request to Platform KMS Team is not delivered',
    );
  });

  it('adds one request per owner action behind one check (complex flow)', async () => {
    const w = split((records) => {
      const second = {
        ...(records.find((item) => item.key === 'OWN-1') as Json),
        key: 'OWN-2',
        title: 'Rotate the second key policy',
        support_group: 'Platform Network Team',
      };
      records.push(second);
      (records.find((item) => item.key === 'CHK-1') as Json).depends_on = ['OWN-1', 'OWN-2'];
    });
    await run(w, '--config', '/c.json');
    const body = String(itemOf(w, 'Check the key policy change')?.description);
    expect(body).toContain('Request to Platform KMS Team');
    expect(body).toContain('Request to Platform Network Team');
  });

  it('keeps the other actions unchanged when nothing depends on a published owner (regression)', async () => {
    const w = world();
    await run(w, '--config', '/c.json');
    expect(JSON.stringify(jsonAt<Json[]>(w, '/r/.work/items.json'))).not.toContain('Request to');
    expect(byKey(planOf(w), 'A-3').reason).toContain('no backlog');
  });
});
