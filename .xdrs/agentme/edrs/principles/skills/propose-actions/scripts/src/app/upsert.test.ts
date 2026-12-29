import type { Analysis } from '../shared/types';
import { exec, fixture, prepare, RUN, worldWithFindings } from '../world_mock';
import type { World } from '../world_mock';

import { runUpsert } from './upsert';

type Obj = Record<string, unknown>;
const batch = JSON.parse(fixture('actions-batch.json')) as {
  executive_summary: string;
  actions: Obj[];
};
const [tls, flag] = batch.actions;
const words = (count: number): string => Array.from({ length: count }, (_, i) => `w${i}`).join(' ');

const upsert = async (world: World, value: unknown, extra: string[] = []) => {
  world.files.set('/w/in/x.json', JSON.stringify(value));
  return exec(world, runUpsert, ['--out-dir', RUN, '--file', '/w/in/x.json', ...extra]);
};

const ready = async (extra?: string[]): Promise<World> => {
  const world = worldWithFindings();
  await prepare(world, extra);
  return world;
};

const analysisOf = (world: World): Analysis => world.json<Analysis>(`${RUN}/.work/analysis.json`);

describe('upsert-action', () => {
  it('saves a batch with the plan summary and reports what is still uncovered', async () => {
    const world = await ready();
    const result = await upsert(world, batch);
    expect(result.code).toBe(0);
    expect(result.out).toContain(
      'saved: 2 action(s), 2 in the plan; 1 pending finding(s) not covered yet',
    );
    expect(analysisOf(world).actions.map((action) => action.key)).toEqual([
      'harden-payments-tls',
      'clean-checkout-flag',
    ]);
    expect(analysisOf(world).executive_summary).toBe(batch.executive_summary);
  });

  it('accepts one action or an array, and updates by key', async () => {
    const world = await ready();
    expect((await upsert(world, tls)).code).toBe(0);
    expect((await upsert(world, [flag])).code).toBe(0);
    expect((await upsert(world, { ...tls, title: 'New title' })).code).toBe(0);
    const { actions } = analysisOf(world);
    expect(actions).toHaveLength(2);
    expect(actions[0].title).toBe('New title');
  });

  it.each<[string, Obj, string]>([
    ['findings not a list', { ...tls, findings: 'CS-1' }, 'must be a list'],
    [
      'badly shaped findings',
      { ...tls, findings: ['CS-1'] },
      'each item must be { producer, key }',
    ],
    [
      'unknown finding',
      { ...tls, findings: [{ producer: 'code-scanner', key: 'CS-99' }] },
      'is not a pending finding',
    ],
    [
      'resolved finding',
      { ...tls, findings: [{ producer: 'code-scanner', key: 'CS-4' }] },
      'is not a pending finding',
    ],
    [
      'duplicated finding',
      {
        ...tls,
        findings: [
          { producer: 'code-scanner', key: 'CS-1' },
          { producer: 'code-scanner', key: 'CS-1' },
        ],
      },
      'is listed twice',
    ],
    ['computed urgency', { ...tls, urgency: 'now' }, 'urgency: is computed by build'],
    [
      'long description',
      { ...tls, description: words(201) },
      'description: 201 words, 1 over the cap of 200',
    ],
    ['long summary', { ...tls, executive_summary: words(50) }, 'executive_summary: 50 words'],
    ['no description', { ...tls, description: ' ' }, 'description: required'],
    ['no grounding', { ...tls, grounding: undefined }, 'grounding: required'],
    ['bad grounding level', { ...tls, grounding: { level: 'sure' } }, 'grounding.level'],
    ['no complexity', { ...tls, complexity: undefined }, 'complexity: required'],
    [
      'no complexity reasoning',
      { ...tls, complexity_reasoning: ' ' },
      'complexity_reasoning: required',
    ],
    ['bad complexity', { ...tls, complexity: 'huge' }, 'complexity'],
    [
      'long complexity reasoning',
      { ...tls, complexity_reasoning: words(41) },
      'complexity_reasoning: 41 words',
    ],
    [
      'grounded without a source',
      { ...tls, how_to_guides: undefined, affected_elements: [{ element: 'gateway' }] },
      'names no source',
    ],
    ['research mismatch', { ...flag, kind: 'fix' }, 'must be "research"'],
    ['reserved key', { ...tls, key: 'placeholder-x' }, 'is reserved for generated placeholders'],
    ['bad key', { ...tls, key: 'a b' }, 'key: required'],
    ['no title', { ...tls, title: '' }, 'title: required'],
    ['self dependency', { ...tls, depends_on: ['harden-payments-tls'] }, 'cannot depend on itself'],
    ['unknown attribute', { ...tls, mood: 'x' }, 'mood'],
  ])('rejects %s', async (_name, action, message) => {
    const world = await ready();
    const result = await upsert(world, action);
    expect(result.code).toBe(2);
    expect(result.err).toContain('REJECTED: nothing was saved');
    expect(result.err).toContain(message);
    expect(world.files.has(`${RUN}/.work/analysis.json`)).toBe(false);
  });

  it('rejects an action that is not an object and a file of another shape', async () => {
    const world = await ready();
    expect((await upsert(world, [42])).err).toContain('actions[0]: must be an object');
    expect((await upsert(world, 'text')).err).toContain('--file must hold one action');
    expect((await upsert(world, { nothing: true })).code).toBe(2);
  });

  it('rejects a finding that another action already closes, in the plan or in the batch', async () => {
    const world = await ready();
    await upsert(world, tls);
    const other = { ...flag, key: 'other', findings: [{ producer: 'code-scanner', key: 'CS-1' }] };
    const inPlan = await upsert(world, other);
    expect(inPlan.err).toContain(
      'code-scanner:CS-1 is already closed by action harden-payments-tls',
    );
    const world2 = await ready();
    const inBatch = await upsert(world2, { actions: [tls, other] });
    expect(inBatch.code).toBe(2);
    expect(inBatch.err).toContain('is already closed by action');
    const twice = await upsert(world2, { actions: [tls, tls] });
    expect(twice.err).toContain('the key appears twice in the batch');
  });

  it('enforces the plan summary cap and the configured caps', async () => {
    const world = await ready();
    const long = await upsert(world, { executive_summary: words(80), actions: [tls] });
    expect(long.err).toContain('executive_summary: 80 words, over the cap of 79');
    const configured = worldWithFindings();
    configured.files.set(
      '/w/cfg.json',
      JSON.stringify({ word_caps: { description: 5 }, max_effort_days: 1 }),
    );
    await prepare(configured, ['--assume-defaults', '--config', '/w/cfg.json']);
    const result = await upsert(configured, tls);
    expect(result.err).toContain('description: ');
    expect(result.err).toContain('effort_days: 2 is over the configured cap of 1');
  });

  it('keeps sensitive types out of shared actions', async () => {
    const world = worldWithFindings();
    world.files.set('/w/cfg.json', JSON.stringify({ sensitive_types: ['compliance'] }));
    await prepare(world, ['--assume-defaults', '--config', '/w/cfg.json']);
    const mixed = {
      ...tls,
      findings: [...(tls.findings as Obj[]), { producer: 'audit-tool', key: 'AT-8' }],
    };
    const result = await upsert(world, mixed);
    expect(result.err).toContain('sensitive type must not share an action');
    const alone = { ...flag, key: 'review', findings: [{ producer: 'audit-tool', key: 'AT-8' }] };
    expect((await upsert(world, alone)).code).toBe(0);
  });

  it('fails without a run folder, a file or a candidates list', async () => {
    const world = worldWithFindings();
    expect(
      (await exec(world, runUpsert, ['--out-dir', RUN, '--file', '/w/in/x.json'])).err,
    ).toContain('does not exist');
    await prepare(world);
    expect(
      (await exec(world, runUpsert, ['--out-dir', RUN, '--file', '/w/in/none.json'])).code,
    ).toBe(2);
    world.files.set('/w/in/x.json', 'not json');
    expect(
      (await exec(world, runUpsert, ['--out-dir', RUN, '--file', '/w/in/x.json'])).err,
    ).toContain('not valid JSON');
    expect((await exec(world, runUpsert, ['--file', '/w/in/x.json'])).err).toContain(
      '--out-dir is required',
    );
  });
});
