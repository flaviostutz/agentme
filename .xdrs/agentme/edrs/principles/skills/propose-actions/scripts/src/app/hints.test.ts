import { exec, fixture, prepare, RUN, worldWithFindings } from '../world_mock';
import type { World } from '../world_mock';
import { buildStandardFile } from '../shared/skill-commons';
import type { ActionHint } from '../shared/skill-commons';
import type { CandidateFinding } from '../shared/types';

import { runBuild } from './build';
import { runRefine } from './refine';
import { hintsSection } from './render-hints';
import { renderActionsChat, renderActionsReport } from './standard-render';
import type { PlanContext } from './standard-render';
import { action, actionsFile } from './standard-fixtures_mock';
import { runUpsert } from './upsert';

type Obj = Record<string, unknown>;

const batch = JSON.parse(fixture('actions-batch.json')) as { actions: Obj[] };
const [tls, flag] = batch.actions;
const HINTS = `${RUN}/action-hints.json`;

const hint = (key: string, extra: Partial<ActionHint> = {}): ActionHint => ({
  key,
  title: `Hint ${key}`,
  status: 'fetched',
  ...extra,
});

const hintsFile = (records: ActionHint[], extra: Obj = {}): string =>
  JSON.stringify({
    ...buildStandardFile<ActionHint>({
      kind: 'action-hints',
      generator: 'code-scanner',
      generatedAt: '2026-05-04T09:00:00Z',
      records,
      provider: {
        skill: 'fetch-tool',
        command: 'fetch-hints --out-dir <run-dir> --keys <key,key>',
      },
    }),
    ...extra,
  });

const ready = async (): Promise<World> => {
  const world = worldWithFindings();
  await prepare(world);
  world.files.set(
    '/w/in/x.json',
    JSON.stringify({ executive_summary: 'Plan.', actions: [tls, flag] }),
  );
  const result = await exec(world, runUpsert, ['--out-dir', RUN, '--file', '/w/in/x.json']);
  if (result.code !== 0) throw new Error(result.err);
  return world;
};

const build = async (world: World) => exec(world, runBuild, ['--out-dir', RUN, '--placeholders']);

describe('action-hints in build', () => {
  it('builds a run without action-hints.json with no hints section and no warning', async () => {
    const world = await ready();
    const result = await build(world);
    expect(result.code).toBe(0);
    expect(world.text(`${RUN}/actions.md`)).not.toContain('Prepared data and tips');
    expect(result.out).not.toContain('hints');
  });

  it('renders the hints of the findings of an action in actions.md', async () => {
    const world = await ready();
    world.files.set(
      HINTS,
      hintsFile([
        hint('code-scanner:CS-1', {
          facts: ['Owner is team Platform'],
          tips: ['Ask the owner first'],
          links: ['https://x.invalid/ticket/1'],
          files: ['.work/hints/CS-1.txt'],
        }),
        hint('code-scanner:CS-2', { status: 'pending' }),
      ]),
    );
    const result = await build(world);
    expect(result.code).toBe(0);
    const report = world.text(`${RUN}/actions.md`);
    expect(report).toContain('#### Prepared data and tips');
    expect(report).toContain('CS-1: fetched');
    expect(report).toContain('Fact: Owner is team Platform');
    expect(report).toContain('Tip: Ask the owner first');
    expect(report).toContain('Link: [https://x.invalid/ticket/1](https://x.invalid/ticket/1)');
    expect(report).toContain('File: [.work/hints/CS-1.txt](.work/hints/CS-1.txt)');
    expect(report).toContain('CS-2: pending, not fetched yet; refine fetches it');
    expect(report).toContain('AT-7: no hints for this finding');
    expect(result.out).not.toContain('failed hints');
  });

  it('warns once in chat.md when a hint failed, with the count', async () => {
    const world = await ready();
    world.files.set(
      HINTS,
      hintsFile([
        hint('code-scanner:CS-1', { status: 'failed', reason: 'timeout' }),
        hint('code-scanner:CS-2', { status: 'failed', reason: 'timeout' }),
        hint('audit-tool:AT-7', { status: 'pending' }),
      ]),
    );
    const result = await build(world);
    expect(result.out.match(/> Warning:.*failed hints/g)).toHaveLength(1);
    expect(result.out).toContain('2 finding(s) have failed hints');
    expect(world.text(`${RUN}/actions.md`)).toContain('CS-1: failed, timeout');
  });

  it('halts with exit code 2 for a newer schema_version', async () => {
    const world = await ready();
    world.files.set(HINTS, hintsFile([hint('code-scanner:CS-1')], { schema_version: 2 }));
    const result = await build(world);
    expect(result.code).toBe(2);
    expect(result.err).toContain('action-hints.json');
  });

  it('ignores the hint of an unknown finding with a warning', async () => {
    const world = await ready();
    world.files.set(
      HINTS,
      hintsFile([hint('code-scanner:CS-1', { facts: ['kept'] }), hint('code-scanner:NOPE')]),
    );
    const result = await build(world);
    expect(result.code).toBe(0);
    expect(result.out).toContain('hint code-scanner:NOPE ignored');
    expect(world.text(`${RUN}/actions.md`)).toContain('Fact: kept');
  });
});

describe('action-hints in the renderers', () => {
  const candidate = (key: string, extra: Partial<CandidateFinding> = {}): CandidateFinding => ({
    producer: 'producer-a',
    key,
    title: `Finding ${key}`,
    source_file: '/f.json',
    severity: 'medium',
    status: 'open',
    urgency: 'later',
    cluster: 'c1',
    ...extra,
  });
  const keys = ['f1', 'f2', 'f3', 'f4', 'f5'];
  const findings = new Map(
    keys.map((key) => [
      `producer-a:${key}`,
      candidate(key, { type: key === 'f2' ? 'secret' : 'x' }),
    ]),
  );
  const placeholder = action('p1', keys, {
    title: 'Group',
    doubts: ['not detailed'],
    details: 'Listed only',
  });
  const detailed = action('p2', keys, { title: 'Done', urgency: 'now' });
  const context = (extra: Partial<PlanContext> = {}): PlanContext => ({
    file: actionsFile([placeholder]),
    findings,
    dir: '/run',
    sensitiveTypes: ['secret'],
    ...extra,
  });

  it('caps the findings of a placeholder row at 2 plus a count and keeps all in Related Findings', () => {
    const ctx = context();
    const report = renderActionsReport(ctx);
    const chat = renderActionsChat(ctx, report);
    expect(chat).toContain('| 🔵1🔵2 +3 |');
    expect(report).toContain('| 🔵1🔵2 +3 |');
    const related = report.split('#### Related Findings')[1];
    expect(related).toContain('f5');
  });

  it('keeps 5 findings in the row of a detailed action', () => {
    const chat = renderActionsChat(
      context({ file: actionsFile([detailed]) }),
      renderActionsReport(context({ file: actionsFile([detailed]) })),
    );
    expect(chat).toContain('🔵1🔵2🔵3🔵4🔵5');
  });

  it('shows no text for the hint of a sensitive finding', () => {
    const hints = new Map([
      ['producer-a:f1', hint('producer-a:f1', { facts: ['visible fact'] })],
      ['producer-a:f2', hint('producer-a:f2', { facts: ['SECRET TEXT'], tips: ['SECRET TIP'] })],
    ]);
    const text = hintsSection(context({ hints }), placeholder).join('\n');
    expect(text).toContain('visible fact');
    expect(text).not.toContain('SECRET');
    expect(text).toContain('skipped');
  });
});

describe('action-hints in refine', () => {
  const PLACEHOLDER = 'placeholder-security-compliance-access-control';
  const base = `${RUN}/.work/refine/security-compliance-access-control`;
  const refine = async (world: World) =>
    exec(world, runRefine, ['--out-dir', RUN, '--keys', PLACEHOLDER]);

  it('puts the hints in the context and prints the findings without hints with the provider', async () => {
    const world = await ready();
    await build(world);
    world.files.set(HINTS, hintsFile([hint('audit-tool:AT-8', { status: 'pending' })]));
    const result = await refine(world);
    expect(result.code).toBe(0);
    const context = world.json<{ hints: { key: string; hint: ActionHint | null }[] }>(
      `${base}.context.json`,
    );
    expect(context.hints).toEqual([
      { producer: 'audit-tool', key: 'AT-8', hint: expect.objectContaining({ status: 'pending' }) },
    ]);
    expect(result.out).toContain('audit-tool:AT-8');
    expect(result.out).toContain(`fetch-hints --out-dir ${RUN} --provider`);
    expect(result.out).toContain('--keys audit-tool:AT-8');
    expect(result.out).toContain('then repeat refine');
  });

  it('has no hints in the context without the file', async () => {
    const world = await ready();
    await build(world);
    const result = await refine(world);
    expect(result.code).toBe(0);
    expect(world.json<Obj>(`${base}.context.json`)).not.toHaveProperty('hints');
    expect(result.out).not.toContain('hints:');
  });

  it('refreshes the context on a repeat but keeps a filled skeleton', async () => {
    const world = await ready();
    await build(world);
    world.files.set(HINTS, hintsFile([hint('audit-tool:AT-8', { status: 'pending' })]));
    await refine(world);
    world.files.set(
      `${base}.action.json`,
      JSON.stringify({ key: 'security-compliance-access-control', title: 'Filled in' }),
    );
    world.files.set(HINTS, hintsFile([hint('audit-tool:AT-8', { facts: ['now fetched'] })]));
    const result = await refine(world);
    expect(world.json<Obj>(`${base}.action.json`).title).toBe('Filled in');
    expect(result.out).toContain('kept: already filled in');
    expect(result.out).toContain('every finding has its hints');
    expect(world.text(`${base}.context.json`)).toContain('now fetched');
  });
});
