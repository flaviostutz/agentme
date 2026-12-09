import { type Graph, nextNode, renderTree, runGraph } from './graph';
import { createWorld, getJson } from './world_mock';

const run = (
  world: ReturnType<typeof createWorld>,
  argv: string[],
): { code: number; out: Record<string, unknown> } => {
  world.stdout.length = 0;
  const code = runGraph(['--root-dir', 'root', ...argv], world.deps);
  return { code, out: JSON.parse(world.stdout.join('')) as Record<string, unknown> };
};

const brazil = (): ReturnType<typeof createWorld> => {
  const world = createWorld();
  run(world, [
    '--action',
    'init',
    '--id',
    'brazil',
    '--question',
    'Climate change in Brazil and economy',
  ]);
  run(world, [
    '--action',
    'add-child',
    '--parent',
    'brazil',
    '--id',
    'carbon',
    '--question',
    'Carbon emissions concepts',
    '--concept',
    'C3 carbon',
  ]);
  run(world, [
    '--action',
    'add-child',
    '--parent',
    'carbon',
    '--id',
    'amazon',
    '--question',
    'Carbon and the Amazon',
    '--concept',
    'C1 amazon',
  ]);
  run(world, [
    '--action',
    'add-child',
    '--parent',
    'brazil',
    '--id',
    'farms',
    '--question',
    'CO2 absorption in farms',
    '--concept',
    'C4 farms',
  ]);
  run(world, [
    '--action',
    'add-child',
    '--parent',
    'farms',
    '--id',
    'nitrogen',
    '--question',
    'Nitrogen cycle',
    '--concept',
    'C2 nitrogen',
  ]);
  return world;
};

const graph = (world: ReturnType<typeof createWorld>): Graph =>
  getJson(world, 'root/graph.json') as Graph;

describe('graph', () => {
  it('builds the example chain with depths and folders', () => {
    const world = brazil();
    expect(graph(world).nodes.map((node) => `${node.id}:${node.depth}`)).toEqual([
      'brazil:0',
      'carbon:1',
      'amazon:2',
      'farms:1',
      'nitrogen:2',
    ]);
    expect(world.dirs.has('root/amazon/data')).toBe(true);
    expect(
      run(world, ['--action', 'init', '--id', 'brazil', '--question', 'x']).out['status'],
    ).toBe('exists');
    expect(() => run(world, ['--action', 'init', '--id', 'other', '--question', 'x'])).toThrow(
      /already exists/,
    );
  });

  it('links a duplicate question instead of adding a node (DAG)', () => {
    const world = brazil();
    const result = run(world, [
      '--action',
      'add-child',
      '--parent',
      'carbon',
      '--id',
      'n2',
      '--question',
      'nitrogen  cycle!',
      '--concept',
      'C5',
    ]);
    expect(result.out).toMatchObject({ status: 'linked', id: 'nitrogen' });
    expect(graph(world).edges).toContainEqual({ parent: 'carbon', child: 'nitrogen' });
    expect(graph(world).nodes).toHaveLength(5);
  });

  it('refuses cycles', () => {
    const world = brazil();
    expect(
      run(world, ['--action', 'link', '--parent', 'amazon', '--child', 'brazil']),
    ).toMatchObject({ code: 2, out: { status: 'cycle' } });
    expect(run(world, ['--action', 'link', '--parent', 'amazon', '--child', 'amazon']).code).toBe(
      2,
    );
    expect(
      run(world, ['--action', 'link', '--parent', 'amazon', '--child', 'nitrogen']).out['status'],
    ).toBe('linked');
    expect(
      run(world, [
        '--action',
        'add-child',
        '--parent',
        'nitrogen',
        '--id',
        'z',
        '--question',
        'Carbon emissions concepts',
        '--concept',
        'c',
      ]).code,
    ).toBe(2);
  });

  it('enforces depth and node limits until raised', () => {
    const world = brazil();
    run(world, [
      '--action',
      'add-child',
      '--parent',
      'amazon',
      '--id',
      'deep',
      '--question',
      'Level 3',
      '--concept',
      'c',
    ]);
    expect(
      run(world, [
        '--action',
        'add-child',
        '--parent',
        'deep',
        '--id',
        'deeper',
        '--question',
        'Level 4',
        '--concept',
        'c',
      ]),
    ).toMatchObject({ code: 3, out: { status: 'limit-depth' } });
    for (let index = 0; index < 4; index += 1) {
      run(world, [
        '--action',
        'add-child',
        '--parent',
        'brazil',
        '--id',
        `x${index}`,
        '--question',
        `Extra ${index}`,
        '--concept',
        'c',
      ]);
    }
    expect(graph(world).nodes).toHaveLength(10);
    expect(
      run(world, [
        '--action',
        'add-child',
        '--parent',
        'brazil',
        '--id',
        'x11',
        '--question',
        'Eleventh',
        '--concept',
        'c',
      ]),
    ).toMatchObject({ code: 3, out: { status: 'limit-nodes' } });
    expect(
      run(world, ['--action', 'raise-limits', '--max-nodes', '12', '--max-depth', '4']).out,
    ).toMatchObject({ limits: { maxDepth: 4, maxNodes: 12 } });
    expect(
      run(world, [
        '--action',
        'add-child',
        '--parent',
        'brazil',
        '--id',
        'x11',
        '--question',
        'Eleventh',
        '--concept',
        'c',
      ]).code,
    ).toBe(0);
    expect(() => run(world, ['--action', 'raise-limits', '--max-nodes', '5'])).toThrow(
      /--max-nodes/,
    );
  });

  it('walks depth-first and resumes paused nodes', () => {
    const world = brazil();
    expect((run(world, ['--action', 'next']).out['node'] as { id: string }).id).toBe('amazon');
    run(world, ['--action', 'set-status', '--id', 'amazon', '--status', 'running', '--phase', '2']);
    run(world, ['--action', 'set-status', '--id', 'amazon', '--status', 'paused']);
    run(world, ['--action', 'set-status', '--id', 'amazon', '--status', 'paused']);
    const paused = run(world, ['--action', 'next']).out['node'] as {
      status: string;
      resumeStatus: string;
      phase: number;
    };
    expect(paused).toMatchObject({ status: 'paused', resumeStatus: 'running', phase: 2 });
    for (const id of ['amazon', 'carbon', 'nitrogen'])
      run(world, ['--action', 'set-status', '--id', id, '--status', 'done']);
    expect((run(world, ['--action', 'next']).out['node'] as { id: string }).id).toBe('farms');
    for (const id of ['farms', 'brazil'])
      run(world, ['--action', 'set-status', '--id', id, '--status', 'done']);
    expect(run(world, ['--action', 'next']).out).toEqual({ status: 'complete' });
    expect(() =>
      run(world, ['--action', 'set-status', '--id', 'brazil', '--status', 'done', '--phase', '9']),
    ).toThrow(/--phase/);
  });

  it('renders the tree', () => {
    const world = brazil();
    run(world, ['--action', 'set-status', '--id', 'farms', '--status', 'paused']);
    world.stdout.length = 0;
    expect(runGraph(['--root-dir', 'root', '--action', 'show'], world.deps)).toBe(0);
    const tree = world.stdout.join('');
    expect(tree).toContain('    amazon [planned, phase 0, standard] Carbon and the Amazon');
    expect(tree).toContain('  farms [paused (resume: planned)');
    expect(renderTree({ ...graph(world), root: 'missing' })).toBe('\n');
  });

  it('validates arguments', () => {
    const world = brazil();
    expect(() => run(world, ['--action', 'nope'])).toThrow(/unknown --action/);
    expect(() =>
      run(world, [
        '--action',
        'add-child',
        '--parent',
        'ghost',
        '--id',
        'a',
        '--question',
        'q',
        '--concept',
        'c',
      ]),
    ).toThrow(/not found/);
    expect(() =>
      run(world, [
        '--action',
        'add-child',
        '--parent',
        'brazil',
        '--id',
        'Bad Slug',
        '--question',
        'q2',
        '--concept',
        'c',
      ]),
    ).toThrow(/kebab-case/);
    expect(() =>
      run(world, [
        '--action',
        'add-child',
        '--parent',
        'brazil',
        '--id',
        'carbon',
        '--question',
        'q3',
        '--concept',
        'c',
      ]),
    ).toThrow(/already used/);
    expect(() =>
      run(world, ['--action', 'init', '--id', 'x', '--question', 'q', '--preset', 'huge']),
    ).toThrow();
    expect(() => runGraph(['--root-dir', 'empty', '--action', 'next'], createWorld().deps)).toThrow(
      /no graph.json/,
    );
    expect(
      nextNode({
        version: 1,
        root: 'r',
        limits: { maxDepth: 3, maxNodes: 10 },
        nodes: [],
        edges: [{ parent: 'r', child: 'r' }],
      }),
    ).toBeUndefined();
  });
});
