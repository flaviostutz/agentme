import { exec, fixture, FINDINGS_A, prepare, RUN, RUNS, worldWithFindings } from '../world_mock';
import type { World } from '../world_mock';
import type { Analysis } from '../shared/types';

import { runBuild } from './build';
import { runCandidates } from './candidates';
import { runCheck } from './check';
import { runMatch } from './match';
import type { MatchFile } from './match';
import { runRefine } from './refine';
import { runUpsert } from './upsert';

type Obj = Record<string, unknown>;
type Plan = { records: Obj[] };

const batch = JSON.parse(fixture('actions-batch.json')) as { actions: Obj[] };
const RUN2 = `${RUNS}/run2`;

const save = async (world: World, value: unknown, run = RUN): Promise<void> => {
  world.files.set('/w/in/x.json', JSON.stringify(value));
  const result = await exec(world, runUpsert, ['--out-dir', run, '--file', '/w/in/x.json']);
  if (result.code !== 0) throw new Error(result.err);
};

// The first run: both actions detailed, the access review listed.
const firstRun = async (): Promise<World> => {
  const world = worldWithFindings();
  await prepare(world);
  await save(world, batch);
  const built = await exec(world, runBuild, ['--out-dir', RUN, '--placeholders']);
  if (built.code !== 0) throw new Error(built.err);
  return world;
};

type Finding = Obj & { key: string };
const edit = (world: World, change: (records: Finding[]) => Finding[]): void => {
  const file = JSON.parse(world.text(FINDINGS_A)) as { records: Finding[] };
  world.files.set(FINDINGS_A, JSON.stringify({ ...file, records: change(file.records) }));
};

const secondRun = async (world: World): Promise<void> => {
  const result = await exec(world, runCandidates, [
    '--findings',
    '/w/in/code-scanner',
    '--findings',
    '/w/in/audit-tool',
    '--run-name',
    'run2',
    '--assume-defaults',
  ]);
  if (result.code !== 0) throw new Error(result.err);
};

const match = async (world: World, extra: string[] = ['--previous', RUN]) =>
  exec(world, runMatch, ['--out-dir', RUN2, ...extra]);
const matched = (world: World): MatchFile => world.json<MatchFile>(`${RUN2}/.work/match.json`);
const analysis = (world: World): Analysis => world.json<Analysis>(`${RUN2}/.work/analysis.json`);
const buildSecond = async (world: World) =>
  exec(world, runBuild, ['--out-dir', RUN2, '--placeholders', '--previous', RUN]);
const verdicts = (file: MatchFile): Record<string, string> =>
  Object.fromEntries(file.actions.map((item) => [item.key, item.verdict]));

const freshVulnerability = (key: string, resource = 'payments-api'): Finding => ({
  key,
  title: `New finding ${key}`,
  severity: 'medium',
  status: 'open',
  type: 'vulnerability',
  resource,
  support_group: 'Platform',
  target_date: '2026-07-01',
});

describe('match', () => {
  it('carries every action of an identical rerun and builds them as unchanged (regression)', async () => {
    const world = await firstRun();
    await secondRun(world);
    const result = await match(world);
    expect(result.code).toBe(0);
    expect(result.out).toContain('2 unchanged, 0 to update, 0 gone; 1 new finding(s)');
    const file = matched(world);
    expect(file.pending_patch).toEqual([]);
    expect(file.budget).toEqual({ detail_top: 1, reused: 2, to_detail: 0 });
    expect(file.detail_clusters).toEqual([]);
    expect(analysis(world).actions.map((action) => action.key)).toEqual([
      'harden-payments-tls',
      'clean-checkout-flag',
    ]);

    expect((await buildSecond(world)).code).toBe(0);
    expect((await exec(world, runCheck, ['--out-dir', RUN2])).code).toBe(0);
    const { records } = world.json<Plan>(`${RUN2}/actions.json`);
    expect(
      records.filter((record) => record.key !== 'placeholder-security-compliance-access-control'),
    ).toEqual([
      expect.objectContaining({ key: 'harden-payments-tls', change: 'unchanged' }),
      expect.objectContaining({ key: 'clean-checkout-flag', change: 'unchanged' }),
    ]);
  });

  it('keeps the action when a finding is resolved and asks for a text patch (happy flow)', async () => {
    const world = await firstRun();
    edit(world, (records) =>
      records.map((record) => (record.key === 'CS-2' ? { ...record, status: 'resolved' } : record)),
    );
    await secondRun(world);
    const result = await match(world);
    expect(result.out).toContain('1 unchanged, 1 to update');
    expect(result.out).toContain('patch: harden-payments-tls: 1 finding(s) removed');
    const file = matched(world);
    expect(verdicts(file)['harden-payments-tls']).toBe('update');
    expect(analysis(world).actions[0].findings).toEqual([
      { producer: 'code-scanner', key: 'CS-1' },
      { producer: 'audit-tool', key: 'AT-7' },
    ]);

    await buildSecond(world);
    const blocked = await exec(world, runCheck, ['--out-dir', RUN2]);
    expect(blocked.code).toBe(2);
    expect(blocked.err).toContain('harden-payments-tls: its findings changed');

    await save(
      world,
      {
        ...analysis(world).actions[0],
        executive_summary: 'One configuration change closes the two remaining findings.',
      },
      RUN2,
    );
    expect(matched(world)).toMatchObject({ pending_patch: [], patched: ['harden-payments-tls'] });
    await buildSecond(world);
    expect((await exec(world, runCheck, ['--out-dir', RUN2])).code).toBe(0);
    const changed = world
      .json<Plan>(`${RUN2}/actions.json`)
      .records.find((record) => record.key === 'harden-payments-tls');
    expect(changed).toMatchObject({ change: 'changed' });
    expect((changed?.changelog as string[])[0]).toContain('findings:');
  });

  it('joins a new finding of the same support group, type and resource to the action (complex flow)', async () => {
    const world = await firstRun();
    edit(world, (records) => [...records, freshVulnerability('CS-5')]);
    await secondRun(world);
    await match(world);
    const file = matched(world);
    expect(file.actions.find((item) => item.key === 'harden-payments-tls')).toMatchObject({
      verdict: 'update',
      added: ['code-scanner:CS-5'],
    });
    expect(file.review).toEqual([]);
    expect(file.new_findings).toEqual(['audit-tool:AT-8']);
  });

  it('keeps a finding of another type or resource out of the actions (edge case)', async () => {
    const world = await firstRun();
    edit(world, (records) => [...records, freshVulnerability('CS-6', 'billing')]);
    await secondRun(world);
    await match(world);
    const file = matched(world);
    expect(file.new_findings).toContain('code-scanner:CS-6');
    expect(verdicts(file)).toMatchObject({
      'harden-payments-tls': 'unchanged',
      'clean-checkout-flag': 'unchanged',
    });
  });

  it('flags an action that gained mostly new findings but not one that lost findings (edge case)', async () => {
    const world = await firstRun();
    edit(world, (records) => [
      ...records,
      ...['CS-7', 'CS-8', 'CS-9', 'CS-10'].map((key) => freshVulnerability(key)),
    ]);
    await secondRun(world);
    await match(world);
    expect(matched(world).review).toEqual([
      expect.objectContaining({ key: 'harden-payments-tls' }),
    ]);
  });

  it('asks for a patch when only the target date of a kept finding changed (edge case)', async () => {
    const world = await firstRun();
    edit(world, (records) =>
      records.map((record) =>
        record.key === 'CS-1' ? { ...record, target_date: '2026-06-01' } : record,
      ),
    );
    await secondRun(world);
    await match(world);
    expect(matched(world).pending_patch).toEqual([
      {
        key: 'harden-payments-tls',
        reasons: ['1 finding(s) changed severity, state or target date'],
      },
    ]);
  });

  it('lists an action without pending findings as gone and warns when little is left (edge case)', async () => {
    const world = await firstRun();
    edit(world, (records) =>
      records.map((record) =>
        ['CS-1', 'CS-2'].includes(record.key) ? { ...record, status: 'resolved' } : record,
      ),
    );
    world.files.set(
      '/w/in/audit-tool/findings.json',
      world
        .text('/w/in/audit-tool/findings.json')
        .replace(/"key": "AT-7"([^}]*?)"status": "open"/s, '"key": "AT-7"$1"status": "resolved"'),
    );
    await secondRun(world);
    const result = await match(world);
    expect(verdicts(matched(world))).toMatchObject({
      'harden-payments-tls': 'gone',
      'clean-checkout-flag': 'unchanged',
    });
    expect(result.out).toContain('only 1 of 4 findings of the previous plan are still pending');
    expect(analysis(world).actions.map((action) => action.key)).toEqual(['clean-checkout-flag']);
  });

  it('forces findings out with --new and drops an action with --redo (edge case)', async () => {
    const world = await firstRun();
    await secondRun(world);
    await match(world, ['--previous', RUN, '--new', 'code-scanner:CS-2']);
    expect(matched(world).new_findings).toContain('code-scanner:CS-2');
    expect(analysis(world).actions[0].findings).toHaveLength(2);

    await match(world, ['--previous', RUN, '--redo', 'harden-payments-tls']);
    const file = matched(world);
    expect(file.carried).toEqual(['clean-checkout-flag']);
    expect(file.new_findings).toEqual(
      expect.arrayContaining(['code-scanner:CS-1', 'code-scanner:CS-2', 'audit-tool:AT-7']),
    );
    expect(file.budget).toEqual({ detail_top: 1, reused: 1, to_detail: 0 });
  });

  it('details the top cluster when nothing is reused (edge case)', async () => {
    const world = await firstRun();
    await secondRun(world);
    await match(world, ['--previous', RUN, '--redo', 'harden-payments-tls,clean-checkout-flag']);
    const file = matched(world);
    expect(file.budget).toEqual({ detail_top: 1, reused: 0, to_detail: 1 });
    expect(file.detail_clusters).toHaveLength(1);
    expect(file.research.filter((item) => item.detail)).toHaveLength(1);
    expect(file.research[0]).toMatchObject({ sensitive: false });
  });

  it('only writes the research facts without a previous plan (smoke)', async () => {
    const world = await firstRun();
    await secondRun(world);
    const result = await match(world, []);
    expect(result.out).toContain('no previous plan given');
    const file = matched(world);
    expect(file.carried).toEqual([]);
    expect(file.new_findings).toHaveLength(5);
    expect(file.budget.to_detail).toBe(1);
  });

  it('fits by key only and warns when the previous run has no candidates (adversarial/invalid)', async () => {
    const world = await firstRun();
    world.files.delete(`${RUN}/.work/candidates.json`);
    edit(world, (records) => [...records, freshVulnerability('CS-5')]);
    await secondRun(world);
    const result = await match(world);
    expect(result.out).toContain('fitted by key only');
    const file = matched(world);
    expect(file.new_findings).toContain('code-scanner:CS-5');
    expect(verdicts(file)['harden-payments-tls']).toBe('unchanged');
  });

  it('never reuses a placeholder of the previous plan (edge case)', async () => {
    const world = await firstRun();
    world.files.delete(`${RUN}/.work/analysis.json`);
    await secondRun(world);
    await match(world);
    const file = matched(world);
    expect(file.carried).toEqual(['harden-payments-tls', 'clean-checkout-flag']);
    expect(file.new_findings).toEqual(['audit-tool:AT-8']);
    expect(analysis(world).actions[0]).not.toHaveProperty('severity');
    expect(analysis(world).actions[0]).not.toHaveProperty('change');
  });

  it('carries a monitor and its fix together and keeps an owner action without findings (complex flow)', async () => {
    const world = await firstRun();
    const [fix, flag] = batch.actions;
    const owner = {
      ...flag,
      key: 'find-owner',
      findings: [],
      kind: 'research',
    };
    await save(world, { actions: [{ ...fix, depends_on: ['find-owner'] }, owner] });
    await exec(world, runBuild, ['--out-dir', RUN, '--placeholders']);
    await secondRun(world);
    await match(world);
    expect(matched(world).carried).toEqual(
      expect.arrayContaining(['harden-payments-tls', 'find-owner']),
    );
  });

  it('refuses to run over actions that match did not carry and allows a rerun otherwise (adversarial/invalid)', async () => {
    const world = await firstRun();
    await secondRun(world);
    await match(world);
    expect((await match(world, ['--previous', RUN, '--new', 'code-scanner:CS-2'])).code).toBe(0);
    await save(
      world,
      {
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
      },
      RUN2,
    );
    const refused = await match(world);
    expect(refused.code).toBe(2);
    expect(refused.err).toContain('match only runs before upsert-action');
  });

  it('rejects unknown --new, --redo and --previous values (adversarial/invalid)', async () => {
    const world = await firstRun();
    await secondRun(world);
    expect((await match(world, ['--previous', RUN, '--new', 'x:y'])).code).toBe(2);
    expect((await match(world, ['--previous', RUN, '--redo', 'nope'])).code).toBe(2);
    expect((await match(world, ['--previous', '/w/none'])).code).toBe(2);
  });

  it('adds the research facts of the cluster to the refine context (integration)', async () => {
    const world = await firstRun();
    edit(world, (records) => [...records, freshVulnerability('CS-6', 'billing')]);
    await secondRun(world);
    await match(world);
    await buildSecond(world);
    const refined = await exec(world, runRefine, ['--out-dir', RUN2, '--next', '1']);
    expect(refined.code).toBe(0);
    const context = world.json<{ research_facts?: { new_findings: number } }>(
      `${RUN2}/.work/refine/${refined.out.match(/refine\/([^.]+)\.context/)?.[1] ?? ''}.context.json`,
    );
    expect(context.research_facts?.new_findings).toBeGreaterThan(0);
  });
});
