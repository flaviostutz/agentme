import { DIRS, exec, fixture, prepare, RUN, RUNS, worldWithFindings } from '../world_mock';
import type { World } from '../world_mock';

import { runBuild } from './build';
import { runCandidates } from './candidates';
import { runCheck } from './check';
import { runRefine } from './refine';
import { runUpsert } from './upsert';

type Obj = Record<string, unknown>;
type Plan = { records: Obj[]; warnings: string[] };

const batch = JSON.parse(fixture('actions-batch.json')) as { actions: Obj[] };
const [tls, flag] = batch.actions;
const review = {
  key: 'review-access',
  title: 'Run the overdue access review',
  kind: 'research',
  executive_summary: 'Run the access review now.',
  description: '1. Ask the owners to confirm access.',
  findings: [{ producer: 'audit-tool', key: 'AT-8' }],
  grounding: { level: 'needs_research', reasoning: 'No guide found.' },
  complexity: 'low',
  complexity_confidence: 'low',
  complexity_reasoning: 'Only an access review is asked for.',
};

const save = async (world: World, value: unknown, run = RUN): Promise<void> => {
  world.files.set('/w/in/x.json', JSON.stringify(value));
  const result = await exec(world, runUpsert, ['--out-dir', run, '--file', '/w/in/x.json']);
  if (result.code !== 0) throw new Error(result.err);
};

const ready = async (actions: unknown[] = batch.actions): Promise<World> => {
  const world = worldWithFindings();
  await prepare(world);
  await save(world, { executive_summary: 'One plan for two producers.', actions });
  return world;
};

const plan = (world: World, run = RUN): Plan => world.json<Plan>(`${run}/actions.json`);
const build = async (world: World, extra: string[] = []) =>
  exec(world, runBuild, ['--out-dir', RUN, ...extra]);

describe('build', () => {
  it('refuses a plan that leaves a pending finding out', async () => {
    const world = await ready();
    const result = await build(world);
    expect(result.code).toBe(2);
    expect(result.err).toContain('audit-tool:AT-8: pending finding not covered by any action');
    expect(result.err).toContain('--placeholders');
    expect(world.files.has(`${RUN}/actions.json`)).toBe(false);
  });

  it('lists what was not detailed as placeholders and computes urgency, target and order', async () => {
    const world = await ready();
    const result = await build(world, ['--placeholders']);
    expect(result.code).toBe(0);
    const { records } = plan(world);
    expect(records.map((record) => record.key)).toEqual([
      'harden-payments-tls',
      'clean-checkout-flag',
      'placeholder-security-compliance-access-control',
    ]);
    expect(records[0]).toMatchObject({
      severity: 'high',
      urgency: 'now',
      target: { date: '2026-05-04', days: 0 },
      support_group: 'Platform',
    });
    expect(records[2]).toMatchObject({
      kind: 'research',
      doubts: ['not detailed'],
      severity: 'medium',
      urgency: 'later',
    });
    expect(records[1].assumed).toContain('target_date');
    expect(result.out).toContain('## Executive summary\n\nOne plan for two producers.');
    expect(result.out).toMatch(/\*\*\[NEEDS REFINING\] (?!Research)/);
    expect(result.out.match(/\[NEEDS REFINING\]/g)).toHaveLength(1);
    expect(result.err).toContain('PRESENT NOW');
    expect(
      result.out.startsWith('Full results: [chat.md](/w/.tmp/propose-actions/run1/chat.md)'),
    ).toBe(true);
    expect(result.out.trimEnd().endsWith(`results-path: ${RUN}/`)).toBe(true);
    expect(world.text(`${RUN}/chat.md`)).toBe(result.out.replace(`results-path: ${RUN}/\n`, ''));
    expect(world.text(`${RUN}/actions.md`)).toContain('# Plan of actions');
    expect(plan(world).warnings.join('\n')).toContain('1 finding(s) are resolved or closed');
  });

  it('keeps the chat to the row cap', async () => {
    const world = await ready();
    const result = await build(world, ['--placeholders', '--max-rows', '1']);
    expect(result.out).toContain('## Not shown (chat.md lists the first 1 actions)');
    expect(result.out).toContain('2 more actions');
    const alias = await build(world, ['--placeholders', '--max-actions', '2']);
    expect(alias.out).toContain('1 more action');
    expect((await build(world, ['--max-rows', '0'])).code).toBe(2);
  });

  it('shows one group with --group and rejects an unknown group', async () => {
    const world = await ready([tls, flag, review]);
    const result = await build(world, ['--group', 'Platform']);
    expect(result.code).toBe(0);
    expect(result.out).toContain('## Platform');
    expect(result.out).not.toContain('## Web');
    expect((await build(world, ['--group', 'Nowhere'])).code).toBe(2);
  });

  it('rejects an analysis that no longer matches the candidates', async () => {
    const world = await ready();
    const analysis = world.json<{ actions: Obj[] }>(`${RUN}/.work/analysis.json`);
    analysis.actions[0].findings = [{ producer: 'code-scanner', key: 'CS-99' }];
    world.files.set(`${RUN}/.work/analysis.json`, JSON.stringify(analysis));
    const result = await build(world, ['--placeholders']);
    expect(result.code).toBe(2);
    expect(result.err).toContain('INVALID ANALYSIS');
  });

  it('checks the depends_on of the plan', async () => {
    const world = await ready([
      { ...tls, depends_on: ['clean-checkout-flag'] },
      { ...flag, depends_on: ['harden-payments-tls'] },
    ]);
    const cycle = await build(world, ['--placeholders']);
    expect(cycle.err).toContain('depends_on forms a cycle');
    await save(world, { ...flag, depends_on: ['missing'] });
    expect((await build(world, ['--placeholders'])).err).toContain(
      'depends_on missing, which is not an action',
    );
  });

  it('orders an action after the one it depends on', async () => {
    const world = await ready([
      { ...tls, depends_on: ['clean-checkout-flag'] },
      { ...flag, support_group: 'Platform' },
      review,
    ]);
    expect((await build(world)).code).toBe(0);
    const keys = plan(world).records.map((record) => record.key);
    expect(keys.indexOf('clean-checkout-flag')).toBeLessThan(keys.indexOf('harden-payments-tls'));
  });

  describe('against the previous plan', () => {
    const second = async (world: World, mutate?: (action: Obj) => Obj): Promise<void> => {
      await exec(world, runCandidates, [...DIRS, '--run-name', 'run2', '--assume-defaults']);
      const actions = [tls, flag, review].map((action) => (mutate ? mutate(action) : action));
      await save(world, { actions }, `${RUNS}/run2`);
    };

    it('keeps the keys and marks what changed', async () => {
      const world = await ready([tls, flag, review]);
      await build(world);
      await second(world, (action) =>
        action.key === 'harden-payments-tls'
          ? { ...action, key: 'renamed', effort_days: 3 }
          : action,
      );
      const result = await exec(world, runBuild, ['--out-dir', `${RUNS}/run2`, '--previous', RUN]);
      expect(result.code).toBe(0);
      const { records } = plan(world, `${RUNS}/run2`);
      const changed = records.find((record) => record.key === 'harden-payments-tls');
      expect(changed).toMatchObject({
        change: 'changed',
        changelog: ['2026-05-04 (run2): effort_days: 2 -> 3'],
      });
      expect(records.filter((record) => record.change === 'unchanged')).toHaveLength(2);
    });

    it('lists previous actions without a counterpart as no longer pending', async () => {
      const world = await ready([tls, flag, review]);
      await build(world);
      await exec(world, runCandidates, [...DIRS, '--run-name', 'run2', '--assume-defaults']);
      const findings = JSON.parse(world.text('/w/in/code-scanner/findings.json')) as {
        records: Obj[];
      };
      findings.records[2].status = 'closed';
      world.files.set('/w/in/code-scanner/findings.json', JSON.stringify(findings));
      await exec(world, runCandidates, [...DIRS, '--run-name', 'run3', '--assume-defaults']);
      await save(world, { actions: [tls, review] }, `${RUNS}/run3`);
      const result = await exec(world, runBuild, [
        '--out-dir',
        `${RUNS}/run3`,
        '--previous',
        `${RUN}/actions.json`,
      ]);
      expect(result.code).toBe(0);
      expect(plan(world, `${RUNS}/run3`).warnings.join('\n')).toContain(
        '1 action(s) of the previous plan have no counterpart',
      );
      expect(world.text(`${RUNS}/run3/actions.md`)).toContain('No longer pending');
    });

    it('shows only what changed in delta mode, and needs a previous plan', async () => {
      const world = await ready([tls, flag, review]);
      expect((await build(world, ['--mode', 'delta'])).code).toBe(2);
      await build(world);
      await exec(world, runCandidates, [...DIRS, '--run-name', 'run2', '--assume-defaults']);
      await save(world, { actions: [tls, flag, review] }, `${RUNS}/run2`);
      const result = await exec(world, runBuild, [
        '--out-dir',
        `${RUNS}/run2`,
        '--compare',
        `${RUN}/actions.json`,
        '--mode',
        'delta',
      ]);
      expect(result.code).toBe(0);
      expect(result.out).toContain('Only new and changed actions are shown.');
      expect(result.out).not.toContain('**[Disable TLS 1.0');
    });

    it('warns instead of halting when the previous plan cannot be read, and fails when it is missing', async () => {
      const world = await ready([tls, flag, review]);
      world.files.set('/w/old/actions.json', 'not json');
      const unreadable = await build(world, ['--previous', '/w/old/actions.json']);
      expect(unreadable.code).toBe(0);
      expect(plan(world).warnings.join('\n')).toContain('could not be compared');
      const missing = await build(world, ['--previous', '/w/none/actions.json']);
      expect(missing.code).toBe(2);
      expect(missing.err).toContain('does not exist');
    });
  });
});

describe('check', () => {
  const built = async (): Promise<World> => {
    const world = await ready([tls, flag, review]);
    await build(world);
    return world;
  };
  const check = async (world: World, extra: string[] = []) =>
    exec(world, runCheck, ['--out-dir', RUN, ...extra]);
  const tamper = (world: World, change: (records: Obj[]) => Obj[]): void => {
    const file = plan(world) as unknown as Obj & { records: Obj[] };
    file.records = change(file.records);
    (file as unknown as { field_meta: Obj }).field_meta.depends_on = {
      meaning: 'Actions that come first',
      sensitive: false,
    };
    world.files.set(`${RUN}/actions.json`, JSON.stringify(file));
  };

  it('accepts a plan that covers every pending finding once', async () => {
    const result = await check(await built());
    expect(result.code).toBe(0);
    expect(result.out).toContain('ok: 3 action(s) cover 5 pending finding(s), each exactly once');
  });

  it('fails on an uncovered finding, a double cover and an unknown finding', async () => {
    const world = await built();
    tamper(world, (records) => records.slice(1));
    expect((await check(world)).err).toContain('pending finding not covered by any action');
    const world2 = await built();
    tamper(world2, (records) => [...records, { ...records[0], key: 'copy' }]);
    expect((await check(world2)).err).toContain('closed by 2 actions');
    const world3 = await built();
    tamper(world3, (records) => [
      { ...records[0], findings: [{ producer: 'code-scanner', key: 'CS-4' }] },
      ...records.slice(1),
    ]);
    expect((await check(world3)).err).toContain('which is not a pending finding');
  });

  it('fails on a bad depends_on, a missing plan and an invalid plan', async () => {
    const world = await built();
    tamper(world, (records) => [{ ...records[0], depends_on: ['nope'] }, ...records.slice(1)]);
    expect((await check(world)).err).toContain('depends_on nope');
    const empty = worldWithFindings();
    await prepare(empty);
    expect((await exec(empty, runCheck, ['--out-dir', RUN])).err).toContain('run build first');
    const wrong = await built();
    wrong.files.set('/w/v2.json', fixture('future-tool/findings.json'));
    const halted = await check(wrong, ['--actions', '/w/v2.json']);
    expect(halted.code).toBe(2);
    expect(halted.err).toContain('HALT');
    const invalid = await check(wrong, ['--actions', '/w/in/code-scanner/findings.json']);
    expect(invalid.code).toBe(2);
    expect(invalid.err).not.toContain('HALT');
  });
});

describe('refine', () => {
  const refine = async (world: World, extra: string[]) =>
    exec(world, runRefine, ['--out-dir', RUN, ...extra]);
  const PLACEHOLDER = 'placeholder-security-compliance-access-control';

  it('prepares the context and an empty action for a listed-only action, and the round trip closes it', async () => {
    const world = await ready();
    await build(world, ['--placeholders']);
    const result = await refine(world, ['--rows', '3']);
    expect(result.code).toBe(0);
    expect(result.out).toContain('refine: 1 action(s) prepared');
    const base = `${RUN}/.work/refine/security-compliance-access-control`;
    const context = world.json<{
      action_key: string;
      findings: { record: Obj }[];
      candidates: Obj[];
    }>(`${base}.context.json`);
    expect(context.action_key).toBe(PLACEHOLDER);
    expect(context.findings[0].record.title).toBe('Access review is overdue');
    expect(context.candidates).toHaveLength(1);
    const skeleton = world.json<Obj>(`${base}.action.json`);
    expect(skeleton.key).toBe('security-compliance-access-control');
    expect(
      (await exec(world, runUpsert, ['--out-dir', RUN, '--file', `${base}.action.json`])).code,
    ).toBe(2);

    await save(world, review);
    const rebuilt = await build(world, ['--placeholders']);
    expect(rebuilt.code).toBe(0);
    expect(
      plan(world).records.some((record) => String(record.key).startsWith('placeholder-')),
    ).toBe(false);
    expect(rebuilt.out).not.toContain('only listed');
    expect((await exec(world, runCheck, ['--out-dir', RUN])).code).toBe(0);
  });

  it('selects by key or by the next placeholders', async () => {
    const world = await ready();
    await build(world, ['--placeholders']);
    expect((await refine(world, ['--keys', PLACEHOLDER])).code).toBe(0);
    expect((await refine(world, ['--next', '5'])).out).toContain('1 action(s) prepared');
  });

  it('rejects wrong selections', async () => {
    const world = await ready();
    await build(world, ['--placeholders']);
    expect((await refine(world, [])).err).toContain('give exactly one of');
    expect((await refine(world, ['--rows', '1', '--next', '1'])).code).toBe(2);
    expect((await refine(world, ['--next', '0'])).err).toContain('--next must be');
    expect((await refine(world, ['--keys', 'nope'])).err).toContain('no such action');
    expect((await refine(world, ['--rows', '9'])).code).toBe(2);
    expect((await refine(world, ['--rows', '1'])).err).toContain('already detailed');
  });

  it('has nothing to do when everything is detailed, and needs a built plan', async () => {
    const world = await ready([tls, flag, review]);
    expect((await refine(world, ['--next', '1'])).err).toContain('run build first');
    await build(world);
    expect((await refine(world, ['--next', '1'])).out).toContain('nothing to refine');
  });
});
