import { exec, fixture, prepare, RUN, worldWithFindings } from '../world_mock';
import type { World } from '../world_mock';

import { runBuild } from './build';
import { runUpsert } from './upsert';

type Obj = Record<string, unknown>;
const batch = JSON.parse(fixture('actions-batch.json')) as { actions: Obj[] };
const [tls] = batch.actions;

const upsert = async (value: unknown): Promise<{ code: number; err: string }> => {
  const world: World = worldWithFindings();
  await prepare(world);
  world.files.set('/w/in/x.json', JSON.stringify(value));
  return exec(world, runUpsert, ['--out-dir', RUN, '--file', '/w/in/x.json']);
};

const withSources = (sources: unknown): Obj => ({ ...tls, sources });
const cite = (on: string, ...links: string[]): Obj => ({ on, links });
const steps = ['description.1', 'description.2', 'description.3'].map((on) =>
  cite(on, 'docs/guide.md'),
);

describe('sources validation in upsert-action', () => {
  it('accepts a source for every step', async () => {
    expect(await upsert(withSources(steps))).toMatchObject({ code: 0 });
    expect(
      await upsert(withSources([...steps, cite('how_to_test', 'https://x.invalid/t')])),
    ).toMatchObject({ code: 0 });
  });

  it('rejects a source of a doubt that does not exist', async () => {
    const result = await upsert(withSources([...steps, cite('doubts.1', 'docs/guide.md')]));
    expect(result.err).toContain('doubts.1');
  });

  it.each<[string, unknown, string]>([
    ['a step without a source', steps.slice(0, 2), 'step 3 of the description cites no source'],
    ['no sources at all', undefined, 'step 1 of the description cites no source'],
    ['an unknown statement', [...steps, cite('mood', 'docs/guide.md')], 'mood'],
    ['a repeated statement', [...steps, cite('description.1', 'docs/guide.md')], 'description.1'],
    [
      'a step that does not exist',
      [...steps, cite('description.9', 'docs/guide.md')],
      'description.9',
    ],
    ['a file that does not exist', [cite('description.1', 'docs/none.md')], 'does not exist'],
    ['a parent path', [cite('description.1', '../secret.md')], 'sources'],
    ['an entry without links', [cite('description.1')], 'sources'],
  ])('rejects %s', async (_name, sources, expected) => {
    const result = await upsert(withSources(sources));
    expect(result.code).toBe(2);
    expect(result.err).toContain(expected);
  });

  it('does not require sources from an action that needs research', async () => {
    const research = {
      ...tls,
      key: 'research-it',
      context_map: undefined,
      sources: undefined,
      kind: 'research',
      grounding: { level: 'needs_research', reasoning: 'Nothing was found.' },
      not_available: ['Procedure'],
    };
    expect((await upsert(research)).code).toBe(0);
  });
});

describe('build --today', () => {
  const built = async (
    ...extra: string[]
  ): Promise<{ world: World; code: number; err: string }> => {
    const world = worldWithFindings();
    await prepare(world);
    world.files.set('/w/in/x.json', JSON.stringify({ actions: [tls] }));
    await exec(world, runUpsert, ['--out-dir', RUN, '--file', '/w/in/x.json']);
    const result = await exec(world, runBuild, ['--out-dir', RUN, '--placeholders', ...extra]);
    return { world, ...result };
  };

  it('dates the plan with the given day', async () => {
    const { world, code } = await built('--today', '2030-01-02');
    expect(code).toBe(0);
    expect(world.text(`${RUN}/actions.md`)).toContain('Generated 2030-01-02T');
  });

  it('rejects a day that is not an ISO date', async () => {
    const { code, err } = await built('--today', '02/01/2030');
    expect(code).not.toBe(0);
    expect(err).toContain('--today must be');
  });
});

describe('the rendering of sources', () => {
  it('links every step and lists doubts as bullets with their sources', async () => {
    const world = worldWithFindings();
    await prepare(world);
    const action = {
      ...tls,
      doubts: ['Is the gateway shared?'],
      sources: [...steps, cite('doubts.1', 'docs/guide.md', 'https://example.invalid/x')],
    };
    world.files.set('/w/in/x.json', JSON.stringify({ actions: [action] }));
    await exec(world, runUpsert, ['--out-dir', RUN, '--file', '/w/in/x.json']);
    await exec(world, runBuild, ['--out-dir', RUN, '--placeholders']);
    const report = world.text(`${RUN}/actions.md`);
    expect(report).toContain('3. [Renew the gateway certificate.](../../../docs/guide.md)');
    expect(report).toContain(
      '#### Doubts, not available and blockers\n\n- Doubt: Is the gateway shared? ([link](../../../docs/guide.md), [link](https://example.invalid/x))',
    );
  });
});
