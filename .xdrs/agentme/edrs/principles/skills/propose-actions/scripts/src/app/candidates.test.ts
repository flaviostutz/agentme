import type { Candidates, Config } from '../shared/types';
import {
  DIRS,
  exec,
  FINDINGS_A,
  FINDINGS_B,
  makeWorld,
  prepare,
  RUN,
  RUNS,
  worldWithFindings,
} from '../world_mock';

import { runCandidates } from './candidates';

describe('candidates', () => {
  it('needs at least one findings file', async () => {
    const result = await exec(worldWithFindings(), runCandidates, []);
    expect(result.code).toBe(2);
    expect(result.err).toContain('usage: candidates');
  });

  it('rejects an unknown flag and a missing file', async () => {
    const world = worldWithFindings();
    expect((await exec(world, runCandidates, ['--nope', 'x'])).code).toBe(2);
    const missing = await exec(world, runCandidates, ['--findings', '/w/in/none/findings.json']);
    expect(missing.code).toBe(2);
    expect(missing.err).toContain('does not exist');
  });

  it('halts on another schema_version', async () => {
    const world = worldWithFindings();
    const result = await exec(world, runCandidates, ['--findings', '/w/in/future-tool']);
    expect(result.code).toBe(2);
    expect(result.err).toContain('HALT');
    expect([...world.files.keys()].some((key) => key.includes('.tmp'))).toBe(false);
  });

  it('reports a file that is not a standard file without the halt prefix', async () => {
    const world = makeWorld({ '/w/in/bad/findings.json': '{ not json' });
    const result = await exec(world, runCandidates, ['--findings', '/w/in/bad']);
    expect(result.code).toBe(2);
    expect(result.err).not.toContain('HALT');
  });

  it('halts when two files belong to the same producer', async () => {
    const world = worldWithFindings();
    world.files.set('/w/in/copy/findings.json', world.text(FINDINGS_A));
    const result = await exec(world, runCandidates, [...DIRS, '--findings', '/w/in/copy']);
    expect(result.code).toBe(2);
    expect(result.err).toContain('two findings files of the producer code-scanner');
  });

  it('asks once per producer and writes nothing when values are missing', async () => {
    const world = worldWithFindings();
    const result = await exec(world, runCandidates, [...DIRS, '--run-name', 'run1']);
    expect(result.code).toBe(3);
    expect(result.err).toContain('NEEDS ANSWER');
    expect(result.err).toContain('- audit-tool: 1 finding(s) lack severity, status, target_date');
    expect(result.err).toContain('- code-scanner:');
    expect([...world.files.keys()].some((key) => key.includes('.tmp'))).toBe(false);
  });

  it('plans open and in_progress findings and clusters them with the defaults', async () => {
    const world = worldWithFindings();
    await prepare(world);
    const candidates = world.json<Candidates>(`${RUN}/.work/candidates.json`);
    expect(candidates.pending.map((item) => item.key).sort()).toEqual([
      'AT-7',
      'AT-8',
      'CS-1',
      'CS-2',
      'CS-3',
    ]);
    expect(candidates.not_pending).toEqual([
      { producer: 'code-scanner', key: 'CS-4', status: 'resolved' },
    ]);
    const urgency = Object.fromEntries(candidates.pending.map((item) => [item.key, item.urgency]));
    expect(urgency).toEqual({
      'AT-7': 'now',
      'CS-1': 'now',
      'CS-2': 'later',
      'CS-3': 'later',
      'AT-8': 'later',
    });
    expect(
      candidates.clusters.map((cluster) => [
        cluster.rank,
        cluster.id,
        cluster.urgency,
        cluster.severity,
      ]),
    ).toEqual([
      [1, 'platform-vulnerability-payments-api', 'now', 'high'],
      [2, 'security-compliance-access-control', 'later', 'medium'],
      [3, 'web-hygiene-checkout', 'later', 'low'],
    ]);
    expect(candidates.clusters.map((cluster) => cluster.suggested_detail)).toEqual([
      true,
      false,
      false,
    ]);
    expect(candidates.warnings.join('\n')).toContain('1 finding(s) are resolved or closed');
    expect(candidates.warnings.join('\n')).toContain('audit-tool');
    const out = world.out.join('');
    expect(out).toContain('config: none, generic defaults apply');
    expect(out).toContain(`run-dir: ${RUN}`);
    expect(out).toContain('previous-candidate: none found');
  });

  it('applies the answers of a producer', async () => {
    const world = worldWithFindings();
    await prepare(world, [
      '--assume',
      'audit-tool:severity=critical,status=open,target_date=2026-05-01',
      '--assume',
      'code-scanner',
    ]);
    const candidates = world.json<Candidates>(`${RUN}/.work/candidates.json`);
    const at8 = candidates.pending.find((item) => item.key === 'AT-8');
    expect(at8).toMatchObject({ severity: 'critical', urgency: 'now', target_date: '2026-05-01' });
  });

  it.each([
    [['--assume', 'audit-tool:severity=urgent'], 'severity must be'],
    [['--assume', 'audit-tool:status=done'], 'status must be'],
    [['--assume', 'audit-tool:target_date=soon'], 'target_date must be'],
    [['--assume', 'audit-tool:mood=high'], 'unknown attribute mood'],
    [['--assume', 'audit-tool:severity'], 'is not name=value'],
    [['--assume', 'nobody:severity=high'], 'no producer'],
    [['--today', '05/04/2026'], '--today must be'],
    [['--detail', '-1'], '--detail must be'],
  ])('rejects %j', async (extra, message) => {
    const result = await exec(worldWithFindings(), runCandidates, [...DIRS, ...extra]);
    expect(result.code).toBe(2);
    expect(result.err).toContain(message);
  });

  it('accepts target_date=none as the absence of a date', async () => {
    const world = worldWithFindings();
    await prepare(world, ['--assume', 'audit-tool:target_date=none', '--assume', 'code-scanner']);
    expect(world.json<Candidates>(`${RUN}/.work/candidates.json`).pending).toHaveLength(5);
  });

  it('uses the config for clusters and urgency, and stores it for the next commands', async () => {
    const world = worldWithFindings();
    world.files.set(
      '/w/cfg.json',
      JSON.stringify({ cluster_by: ['support_group'], urgency_days: 3 }),
    );
    await prepare(world, ['--assume-defaults', '--config', '/w/cfg.json', '--detail', '1']);
    const candidates = world.json<Candidates>(`${RUN}/.work/candidates.json`);
    expect(candidates.clusters.map((cluster) => cluster.id)).toEqual([
      'platform',
      'security',
      'web',
    ]);
    expect(candidates.clusters.map((cluster) => cluster.suggested_detail)).toEqual([
      true,
      false,
      false,
    ]);
    expect(candidates.pending.find((item) => item.key === 'CS-1')?.urgency).toBe('later');
    expect(world.json<Config>(`${RUN}/.work/config.json`).urgency_days).toBe(3);
    expect(world.out.join('')).toContain('config: /w/cfg.json');
  });

  it('exits 2 on an unknown config key or a missing config', async () => {
    const world = worldWithFindings();
    world.files.set('/w/cfg.json', JSON.stringify({ urgency_day: 3 }));
    const unknown = await exec(world, runCandidates, [...DIRS, '--config', '/w/cfg.json']);
    expect(unknown.code).toBe(2);
    expect(unknown.err).toContain('unknown key urgency_day');
    const missing = await exec(world, runCandidates, [...DIRS, '--config', '/w/none.json']);
    expect(missing.code).toBe(2);
    world.files.set('/w/bad.json', 'nope');
    expect((await exec(world, runCandidates, [...DIRS, '--config', '/w/bad.json'])).code).toBe(2);
  });

  it('never overwrites a run folder and finds the previous plan', async () => {
    const world = worldWithFindings();
    world.files.set(`${RUNS}/run0/actions.json`, '{}');
    await prepare(world);
    await prepare(world);
    expect(world.files.has(`${RUNS}/run1-2/.work/candidates.json`)).toBe(true);
    const candidates = world.json<Candidates>(`${RUNS}/run1-2/.work/candidates.json`);
    expect(candidates.previous_candidate).toBe(`${RUNS}/run0/actions.json`);
    expect(world.out.join('')).toContain('ask the user before using it');
  });

  it('writes to --out-dir and names the run with the start time by default', async () => {
    const world = worldWithFindings();
    const custom = await exec(world, runCandidates, [
      ...DIRS,
      '--assume-defaults',
      '--out-dir',
      'out',
    ]);
    expect(custom.code).toBe(0);
    expect(world.files.has('/w/out/.work/candidates.json')).toBe(true);
    const stamped = await exec(world, runCandidates, [...DIRS, '--assume-defaults']);
    expect(stamped.out).toContain(`${RUNS}/20260504100000`);
  });

  it('accepts a findings file path and ignores findings of the other producer in clusters', async () => {
    const world = worldWithFindings();
    const result = await exec(world, runCandidates, [
      '--findings',
      FINDINGS_B,
      '--assume-defaults',
      '--run-name',
      'solo',
    ]);
    expect(result.code).toBe(0);
    expect(world.json<Candidates>(`${RUNS}/solo/.work/candidates.json`).pending).toHaveLength(2);
  });
});
