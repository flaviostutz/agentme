import type { Action, ContextMap, TeamRequest } from '../shared/skill-commons';
import { exec, fixture, prepare, RUN, worldWithFindings } from '../world_mock';
import type { World } from '../world_mock';

import { blockersOf, warningOf } from './render-context';
import { requestErrors } from './plan';
import { action } from './standard-fixtures_mock';
import { runUpsert } from './upsert';
import { runBuild } from './build';
import { runCheck } from './check';

type Obj = Record<string, unknown>;
const batch = JSON.parse(fixture('actions-batch.json')) as { actions: Obj[] };
const [tls] = batch.actions;
const baseMap = tls.context_map as Obj;
const words = (count: number): string => Array.from({ length: count }, (_, i) => `w${i}`).join(' ');

const withMap = (map: Obj | undefined, extra: Obj = {}): Obj => ({
  ...tls,
  context_map: map === undefined ? undefined : { ...baseMap, ...map },
  ...extra,
});

const upsert = async (value: unknown): Promise<{ code: number; err: string }> => {
  const world: World = worldWithFindings();
  await prepare(world);
  world.files.set('/w/in/x.json', JSON.stringify(value));
  return exec(world, runUpsert, ['--out-dir', RUN, '--file', '/w/in/x.json']);
};

const team = (name: string, extra: Obj = {}): Obj => ({
  name,
  role: 'owner',
  source: 'docs/guide.md',
  ...extra,
});
const split = (name: string, impact = 'core'): Obj => ({
  team: name,
  work: 'Change the configuration.',
  based_on: 'docs/guide.md',
  impact,
});

describe('context_map validation in upsert-action', () => {
  it('requires the map on a detailed action only', async () => {
    expect((await upsert(withMap(undefined))).err).toContain(
      'context_map: required for a detailed action',
    );
    const placeholder = {
      ...tls,
      key: 'research-it',
      context_map: undefined,
      kind: 'research',
      grounding: { level: 'needs_research', reasoning: 'Nothing was found.' },
      not_available: ['Procedure'],
    };
    expect((await upsert(placeholder)).code).toBe(0);
  });

  it.each<[string, Obj, string]>([
    [
      'a verified_against with 11 items',
      { verified_against: Array.from({ length: 11 }, () => 'docs/guide.md') },
      'verified_against',
    ],
    ['an absolute path', { verified_against: ['/etc/passwd'] }, 'verified_against'],
    ['a parent path', { verified_against: ['../secret.md'] }, 'verified_against'],
    ['another scheme', { verified_against: ['file:///x'] }, 'verified_against'],
    ['a path that does not exist', { verified_against: ['docs/none.md'] }, 'does not exist'],
    ['an empty verified_against', { verified_against: [] }, 'verified_against'],
    ['a team with an unknown role', { teams: [team('Platform', { role: 'boss' })] }, 'role'],
    ['an unknown key', { mood: 'x' }, 'mood'],
    ['processes missing', { processes: undefined }, 'processes'],
    [
      'two teams without a work_split',
      { teams: [team('Platform'), team('Web', { role: 'consulted' })] },
      'work_split',
    ],
    [
      'a work_split for an unknown team',
      { teams: [team('Platform'), team('Web')], work_split: [split('Platform'), split('Other')] },
      'not in context_map.teams',
    ],
    ['a long text', { architecture: words(260) }, 'context_map: '],
  ])('rejects %s', async (_name, map, message) => {
    const result = await upsert(withMap(map));
    expect(result.code).toBe(2);
    expect(result.err).toContain(message);
  });

  it('accepts a team without documented services and a complete work split', async () => {
    const map = {
      teams: [
        team('Platform', { provides: [{ service: 'TLS', source: 'docs/guide.md' }] }),
        team('Web', { role: 'consulted', provides: 'not_available' }),
      ],
      work_split: [split('Platform'), split('Web', 'supporting')],
    };
    expect((await upsert(withMap(map))).code).toBe(0);
  });

  it('accepts team_request only on a monitor, and rejects a found contact without a source', async () => {
    const request = { team: 'Platform', found: true, how_to_ask: 'Open a ticket.', sources: [] };
    expect((await upsert(withMap({}, { team_request: [request] }))).err).toContain('monitor');
    const monitor = withMap(
      {},
      { kind: 'monitor', key: 'watch', findings: [], team_request: [request] },
    );
    expect((await upsert(monitor)).err).toContain('sources');
    const missing = { team: 'Platform', found: false, how_to_ask: 'Ask somebody.', sources: [] };
    const notFound = { ...monitor, team_request: [missing] };
    expect((await upsert(notFound)).err).toContain('found');
  });
});

const map = (extra: Partial<ContextMap> = {}): ContextMap => ({
  component: 'gateway',
  architecture: 'Edge.',
  references: [],
  teams: [{ name: 'Platform', role: 'owner', source: 'docs/guide.md' }],
  processes: 'not_available',
  verified_against: ['docs/guide.md'],
  ...extra,
});

describe('requestErrors', () => {
  const fix = (key: string, group: string, extra: Partial<Action> = {}): Action =>
    action(key, ['f1'], { kind: 'fix', support_group: group, ...extra });
  const request = (name: string): TeamRequest => ({
    team: name,
    found: false,
    sources: [],
  });
  const monitor = (requests: TeamRequest[], depends: string[]): Action =>
    action('watch', [], {
      kind: 'monitor',
      support_group: 'Web',
      depends_on: depends,
      context_map: map(),
      team_request: requests,
    });

  it('asks the monitor for one request per platform that owns a fix', () => {
    const fixes = [fix('a', 'Platform'), fix('b', 'Security')];
    expect(requestErrors([...fixes, monitor([request('Platform')], ['a', 'b'])])).toEqual([
      'watch: no team_request for team Security (fix b)',
    ]);
    expect(
      requestErrors([...fixes, monitor([request('Platform'), request('Security')], ['a', 'b'])]),
    ).toEqual([]);
  });

  it('skips a monitor without a context map (old runs)', () => {
    const old = action('watch', [], { kind: 'monitor', support_group: 'Web', depends_on: ['a'] });
    expect(requestErrors([fix('a', 'Platform'), old])).toEqual([]);
  });

  it('wants an action of the other team for an external review step', () => {
    const step = {
      team: 'Security',
      step: 'Security reviews every change.',
      kind: 'review' as const,
      before: 'release',
      source: 'docs/guide.md',
    };
    const gated = fix('a', 'Platform', { context_map: map({ processes: [step] }) });
    expect(requestErrors([gated]).join(' ')).toContain('needs an action of that team');
    const review = fix('review', 'Security');
    expect(requestErrors([{ ...gated, depends_on: ['review'] }, review])).toEqual([]);
    const own = fix('a', 'Platform', {
      context_map: map({ processes: [{ ...step, team: 'Platform' }] }),
    });
    expect(requestErrors([own])).toEqual([]);
  });
});

describe('blockers', () => {
  it('shows nothing for a documented action and the most relevant warning otherwise', () => {
    expect(blockersOf(action('a', [], { grounding: { level: 'needs_research' } }))).toEqual([]);
    const lost = action('watch', [], {
      kind: 'monitor',
      team_request: [{ team: 'Platform team with a very long name', found: false, sources: [] }],
      context_map: map({
        teams: [{ name: 'Web', role: 'owner', source: 'docs/guide.md', provides: 'not_available' }],
      }),
    });
    expect(blockersOf(lost).map((item) => item.kind)).toEqual([
      'no_contact',
      'undocumented_services',
    ]);
    const warning = warningOf(lost, { file: { records: [] } as never }) ?? '';
    expect(warning).toMatch(/^Warning: no contact found/u);
    expect(warning.split(/\s+/u).length).toBeLessThan(10);
  });

  it('warns about a detailed action without a map and about contacts only found as links', () => {
    const bare = action('a', [], { grounding: { level: 'grounded' } });
    expect(blockersOf(bare).map((item) => item.kind)).toEqual(['missing_context']);
    const linked = action('watch', [], {
      kind: 'monitor',
      team_request: [
        { team: 'Platform', found: true, how_to_ask: 'Ask.', sources: ['https://x.invalid/a'] },
      ],
    });
    expect(blockersOf(linked).map((item) => item.kind)).toEqual(['unverified_sources']);
  });
});

describe('build with a context map', () => {
  const second = (): Obj => ({
    key: 'watch-tls',
    title: 'Check the TLS fix',
    support_group: 'Web',
    kind: 'monitor',
    executive_summary: 'Confirm that the fix closes the findings.',
    description: '1. Ask the platform team.\n2. Run the scan.',
    sources: [
      { on: 'description.1', links: ['docs/guide.md'] },
      { on: 'description.2', links: ['docs/guide.md'] },
    ],
    findings: [{ producer: 'code-scanner', key: 'CS-3' }],
    depends_on: ['harden-payments-tls'],
    grounding: { level: 'grounded', reasoning: 'The guide says how to scan.' },
    complexity: 'low',
    complexity_reasoning: 'Only a scan is run.',
    how_to_guides: [{ label: 'Guide', url: 'docs/guide.md', use: 'scan' }],
    context_map: {
      ...baseMap,
      teams: [team('Web'), team('Platform', { provides: 'not_available' })],
      work_split: [split('Web', 'supporting'), split('Platform')],
    },
    team_request: [{ team: 'Platform', found: false, sources: [] }],
  });

  it('fails check without the request, and renders the map, the request and the blockers', async () => {
    const world = worldWithFindings();
    await prepare(world);
    world.files.set(
      '/w/in/x.json',
      JSON.stringify({ actions: [tls, { ...second(), team_request: [] }] }),
    );
    await exec(world, runUpsert, ['--out-dir', RUN, '--file', '/w/in/x.json']);
    const failed = await exec(world, runBuild, ['--out-dir', RUN, '--placeholders']);
    expect(failed.code).toBe(2);
    expect(failed.err).toContain('no team_request for team Platform');

    world.files.set('/w/in/x.json', JSON.stringify({ actions: [tls, second()] }));
    const upserted = await exec(world, runUpsert, ['--out-dir', RUN, '--file', '/w/in/x.json']);
    expect(upserted.err).toBe('');
    const built = await exec(world, runBuild, ['--out-dir', RUN, '--placeholders']);
    expect(built.code).toBe(0);
    expect((await exec(world, runCheck, ['--out-dir', RUN])).code).toBe(0);
    const report = world.text(`${RUN}/actions.md`);
    expect(report).toContain('#### Context map');
    expect(report).toContain('How to contact the team was not found.');
    expect(report).not.toContain('## Blockers');
    expect(report).toContain('- Blocker: [no contact found for Platform]');
    expect(world.text(`${RUN}/chat.md`)).toContain('Warning: no contact found');
  });
});
