import { runEnvironmentDeploymentsList } from './environment-deployments-list';
import { runEnvironmentsList } from './environments-list';
import { runPipelineGet } from './pipeline-get';
import { runPipelinesSearch } from './pipelines-search';
import { runRunApprovalsList } from './run-approvals-list';
import { runRunGet } from './run-get';
import { runRunLogsGet } from './run-logs-get';
import { runRepoFileGet } from './repo-file-get';
import { runRunTimeline } from './run-timeline';
import { runRunsList } from './runs-list';
import { runTagsList } from './tags-list';
import { createWorld } from './world_mock';

const PROJECT = 'https://dev.azure.com/contoso/Widgets';
const REPO_URL = `${PROJECT}/_git/widgets`;
const PIPELINE_URL = `${PROJECT}/_build?definitionId=12`;
const RUN_URL = `${PROJECT}/_build/results?buildId=9001`;

type Handler = (uri: string) => unknown;

const azFor =
  (handler: Handler) =>
  (args: readonly string[]): string => {
    const uri = args[args.indexOf('--uri') + 1] ?? '';
    return JSON.stringify(handler(uri));
  };

const failing = (message: string) => (): never => {
  throw Object.assign(new Error('az failed'), { stderr: message });
};

const json = (world: ReturnType<typeof createWorld>): Record<string, any> =>
  JSON.parse(world.stdout.join('')) as Record<string, any>;

const timeline = {
  records: [
    {
      id: 's1',
      type: 'Stage',
      name: 'Build',
      identifier: 'Build',
      state: 'completed',
      result: 'succeeded',
      order: 1,
    },
    {
      id: 's2',
      type: 'Stage',
      name: 'DeployProd',
      identifier: 'DeployProd',
      state: 'pending',
      result: null,
      order: 2,
    },
    { id: 'p1', parentId: 's1', type: 'Phase', name: 'Job', order: 1 },
    {
      id: 'j1',
      parentId: 'p1',
      type: 'Job',
      name: 'Compile',
      order: 1,
      state: 'completed',
      result: 'succeeded',
      log: { id: 12 },
    },
    {
      id: 't1',
      parentId: 'j1',
      type: 'Task',
      name: 'npm test',
      order: 2,
      state: 'completed',
      result: 'failed',
      log: { id: 14 },
      errorCount: 2,
    },
    { id: 'c1', parentId: 's2', type: 'Checkpoint', name: 'Checkpoint', order: 1 },
    {
      id: 'a1',
      parentId: 'c1',
      type: 'Checkpoint.Approval',
      name: 'Approval',
      identifier: 'ap-1',
      order: 1,
    },
    {
      id: 'k1',
      parentId: 'c1',
      type: 'Checkpoint.TaskCheck',
      name: 'Business hours',
      state: 'pending',
      order: 2,
    },
  ],
};

describe('pipelines-search', () => {
  const definitions = {
    value: [
      {
        id: 12,
        name: 'payments-prd',
        path: '\\prod',
        queueStatus: 'enabled',
        process: { type: 2, yamlFilename: 'services/payments/pipeline-prd.yml' },
        repository: { id: 'r1', name: 'widgets', type: 'TfsGit' },
      },
      {
        id: 13,
        name: 'payments-tst',
        process: { type: 2, yamlFilename: 'services/payments/pipeline-tst.yml' },
      },
      { id: 14, name: 'classic', process: { type: 1 } },
    ],
  };
  const handler: Handler = (uri) =>
    uri.includes('/git/repositories/') ? { id: 'r1', name: 'widgets' } : definitions;

  it('finds the YAML pipelines of a repository and ignores classic ones', async () => {
    const world = createWorld({ az: azFor(handler) });
    await runPipelinesSearch(['--repo-url', REPO_URL, '--name', 'payments'], world.deps);
    const output = json(world);
    expect(output).toMatchObject({
      total: 2,
      returned: 2,
      truncated: false,
      repository: { id: 'r1' },
    });
    expect(output.pipelines[0]).toMatchObject({
      id: 12,
      yamlFilename: 'services/payments/pipeline-prd.yml',
      url: `${PROJECT}/_build?definitionId=12`,
    });
    const listCall = world.azCalls.at(-1)?.join(' ') ?? '';
    expect(listCall).toContain('repositoryId=r1');
    expect(listCall).toContain('name=*payments*');
  });

  it('truncates at --limit and filters by --yaml-path', async () => {
    const world = createWorld({ az: azFor(handler) });
    await runPipelinesSearch(['--project-url', PROJECT, '--limit', '1'], world.deps);
    expect(json(world)).toMatchObject({ total: 2, returned: 1, truncated: true, repository: null });
    const filtered = createWorld({ az: azFor(handler) });
    await runPipelinesSearch(
      ['--project-url', PROJECT, '--yaml-path', 'PIPELINE-PRD'],
      filtered.deps,
    );
    expect(json(filtered).pipelines.map((item: { id: number }) => item.id)).toEqual([12]);
  });

  it('searches the --project override', async () => {
    const world = createWorld({ az: azFor(handler) });
    await runPipelinesSearch(['--repo-url', REPO_URL, '--project', 'Other Team'], world.deps);
    expect(world.azCalls.at(-1)?.join(' ')).toContain(
      '/contoso/Other%20Team/_apis/build/definitions',
    );
  });

  it.each([
    [['--repo-url', REPO_URL, '--project-url', PROJECT]],
    [[]],
    [['--project-url', PROJECT, '--project', 'X']],
    [['--project-url', PROJECT, '--limit', '0']],
    [['--project-url', 'https://dev.azure.com/contoso']],
  ])('rejects bad arguments %j', async (argv) => {
    const world = createWorld({ az: azFor(handler) });
    await expect(runPipelinesSearch(argv, world.deps)).rejects.toThrow();
    expect(world.azCalls).toHaveLength(0);
  });
});

describe('pipeline-get', () => {
  it('prints the definition and never prints secret variable values', async () => {
    const world = createWorld({
      az: azFor(() => ({
        id: 12,
        name: 'payments-prd',
        path: '\\prod',
        revision: 4,
        authoredBy: { displayName: 'Ana' },
        process: { type: 2, yamlFilename: 'p.yml' },
        repository: { id: 'r1', name: 'widgets', type: 'TfsGit', defaultBranch: 'refs/heads/main' },
        variables: {
          region: { value: 'eu', allowOverride: true },
          token: { value: 'leaked', isSecret: true },
        },
        triggers: [{ triggerType: 'continuousIntegration' }],
      })),
    });
    await runPipelineGet(['--pipeline-url', PIPELINE_URL], world.deps);
    const output = json(world);
    expect(output).toMatchObject({
      id: 12,
      yamlFilename: 'p.yml',
      authoredBy: 'Ana',
      triggers: [{ triggerType: 'continuousIntegration' }],
    });
    expect(output.variables).toEqual([
      { name: 'region', value: 'eu', isSecret: false, allowOverride: true },
      { name: 'token', value: null, isSecret: true, allowOverride: false },
    ]);
    expect(world.stdout.join('')).not.toContain('leaked');
  });

  it('rejects a run URL', async () => {
    const world = createWorld({ az: azFor(() => ({})) });
    await expect(runPipelineGet(['--pipeline-url', RUN_URL], world.deps)).rejects.toThrow(
      /pipeline URL/,
    );
  });
});

describe('runs-list', () => {
  const builds = {
    value: [
      {
        id: 9001,
        buildNumber: '20260101.2',
        status: 'completed',
        result: 'succeeded',
        sourceBranch: 'refs/heads/main',
        sourceVersion: 'abc1234def',
        finishTime: '2026-01-01T10:00:00Z',
        tags: [],
        requestedFor: { displayName: 'Ana' },
      },
      { id: 9000, buildNumber: '20260101.1', status: 'completed', result: 'failed' },
    ],
  };
  const handler: Handler = (uri) => {
    if (uri.includes('/builds/9001/timeline')) return timeline;
    if (uri.includes('/builds/9000/timeline'))
      throw Object.assign(new Error('x'), { stderr: 'purged' });
    return builds;
  };
  const failingTimeline = (uri: string): string => {
    try {
      return JSON.stringify(handler(uri));
    } catch (error) {
      throw error;
    }
  };

  it('row matches confirmed example (acceptance) and a purged timeline keeps its row', async () => {
    const world = createWorld({
      az: (args) => failingTimeline(args[args.indexOf('--uri') + 1] ?? ''),
    });
    await runRunsList(['--pipeline-url', PIPELINE_URL], world.deps);
    const output = json(world);
    expect(output.count).toBe(2);
    expect(output.runs[0]).toMatchObject({
      id: 9001,
      number: '20260101.2',
      status: 'completed',
      result: 'succeeded',
      branch: 'refs/heads/main',
      commit: 'abc1234def',
      finishTime: '2026-01-01T10:00:00Z',
      tags: [],
      stages: [
        { name: 'Build', state: 'completed', result: 'succeeded' },
        { name: 'DeployProd', state: 'pending', result: null },
      ],
    });
    expect(output.runs[1]).toMatchObject({
      id: 9000,
      stages: null,
      stagesError: expect.stringContaining('purged'),
    });
    expect(world.stderr.join('')).toContain('stages 2/2');
  });

  it('sends every filter to the server and prefixes the branch', async () => {
    const world = createWorld({ az: azFor(() => ({ value: [] })) });
    await runRunsList(
      [
        '--pipeline-url',
        PIPELINE_URL,
        '--top',
        '5',
        '--branch',
        'main',
        '--result',
        'failed',
        '--status',
        'completed',
        '--since',
        '2026-01-01',
      ],
      world.deps,
    );
    const uri = world.azCalls[0]?.join(' ') ?? '';
    for (const part of [
      'definitions=12',
      '$top=5',
      'queryOrder=queueTimeDescending',
      'branchName=refs%2Fheads%2Fmain',
      'resultFilter=failed',
      'statusFilter=completed',
      'minTime=2026-01-01T00%3A00%3A00.000Z',
    ]) {
      expect(uri).toContain(part);
    }
  });

  it('keeps a full refs branch as given', async () => {
    const world = createWorld({ az: azFor(() => ({ value: [] })) });
    await runRunsList(['--pipeline-url', PIPELINE_URL, '--branch', 'refs/tags/v1'], world.deps);
    expect(world.azCalls[0]?.join(' ')).toContain('branchName=refs%2Ftags%2Fv1');
  });

  it.each([
    [['--top', '201']],
    [['--top', 'x']],
    [['--result', 'bogus']],
    [['--status', 'bogus']],
    [['--since', 'not-a-date']],
  ])('rejects %j', async (extra) => {
    const world = createWorld({ az: azFor(() => ({ value: [] })) });
    await expect(
      runRunsList(['--pipeline-url', PIPELINE_URL, ...extra], world.deps),
    ).rejects.toThrow();
    expect(world.azCalls).toHaveLength(0);
  });
});

describe('run-get', () => {
  const handler: Handler = (uri) => {
    if (uri.includes('/build/builds/9001/artifacts')) {
      return {
        value: [
          {
            id: 1,
            name: 'drop',
            resource: { type: 'PipelineArtifact', downloadUrl: 'https://x/secret' },
          },
        ],
      };
    }
    if (uri.includes('/pipelines/12/runs/9001')) {
      return {
        resources: {
          repositories: { self: { refName: 'refs/heads/main', version: 'abc1234def' } },
        },
        templateParameters: { env: 'prod' },
        variables: { token: { value: 'leaked', isSecret: true } },
      };
    }
    return {
      id: 9001,
      buildNumber: '20260101.2',
      definition: { id: 12, name: 'payments-prd' },
      sourceVersion: 'abc1234def',
      tags: ['v1.2.3'],
      requestedFor: { displayName: 'Ana' },
    };
  };

  it('returns every version signal without artifact download URLs or secrets', async () => {
    const world = createWorld({ az: azFor(handler) });
    await runRunGet(['--run-url', RUN_URL], world.deps);
    const output = json(world);
    expect(output).toMatchObject({
      number: '20260101.2',
      commit: 'abc1234def',
      tags: ['v1.2.3'],
      templateParameters: { env: 'prod' },
      repositories: [{ alias: 'self', refName: 'refs/heads/main', version: 'abc1234def' }],
      artifacts: [{ id: 1, name: 'drop', type: 'PipelineArtifact' }],
      notes: [],
    });
    expect(world.stdout.join('')).not.toMatch(/leaked|downloadUrl|https:\/\/x\/secret/);
  });

  it('notes what is unavailable and still prints the build', async () => {
    const world = createWorld({
      az: (args) => {
        const uri = args[args.indexOf('--uri') + 1] ?? '';
        if (uri.includes('/pipelines/') || uri.includes('/artifacts')) return failing('gone')();
        return JSON.stringify({ id: 9001, definition: { id: 12 }, templateParameters: { a: 1 } });
      },
    });
    await runRunGet(['--run-url', RUN_URL], world.deps);
    const output = json(world);
    expect(output.notes).toHaveLength(2);
    expect(output).toMatchObject({ templateParameters: { a: 1 }, repositories: [], artifacts: [] });
  });

  it('skips the pipeline run lookup when the build has no definition', async () => {
    const world = createWorld({
      az: azFor((uri) => (uri.includes('/artifacts') ? {} : { id: 9001 })),
    });
    await runRunGet(['--run-url', RUN_URL], world.deps);
    expect(world.azCalls).toHaveLength(2);
  });
});

describe('run-timeline', () => {
  it('lists stages, jobs and tasks with log ids', async () => {
    const world = createWorld({ az: azFor(() => timeline) });
    await runRunTimeline(['--run-url', RUN_URL], world.deps);
    const output = json(world);
    expect(output.records.map((item: { name: string }) => item.name)).toEqual([
      'Build',
      'Compile',
      'npm test',
      'DeployProd',
    ]);
    expect(output.records[2]).toMatchObject({
      type: 'Task',
      stage: 'Build',
      logId: 14,
      result: 'failed',
      errorCount: 2,
    });
  });

  it('filters by stage name', async () => {
    const world = createWorld({ az: azFor(() => timeline) });
    await runRunTimeline(['--run-url', RUN_URL, '--stage', 'deployprod'], world.deps);
    expect(json(world).records.map((item: { name: string }) => item.name)).toEqual(['DeployProd']);
  });
});

describe('run-timeline table', () => {
  it('prints one line per task with stage, job, result and log id (matches confirmed example)', async () => {
    const world = createWorld({ az: azFor(() => timeline) });
    await runRunTimeline(['--run-url', RUN_URL, '--format', 'table'], world.deps);
    expect(world.stdout.join('')).toBe(
      ['STAGE  JOB      STEP      RESULT  LOG', 'Build  Compile  npm test  failed  14', ''].join(
        '\n',
      ),
    );
  });

  it('rejects an unknown format', async () => {
    const world = createWorld({ az: azFor(() => timeline) });
    await expect(
      runRunTimeline(['--run-url', RUN_URL, '--format', 'xml'], world.deps),
    ).rejects.toThrow('--format must be one of');
  });
});

describe('run-logs-get --step and excerpts', () => {
  const folder = '.tmp/get-azure-devops-contents/contoso-Widgets-9001';
  const task = (id: string, name: string, parentId: string, logId?: number) => ({
    id,
    parentId,
    type: 'Task',
    name,
    ...(logId === undefined ? {} : { log: { id: logId } }),
  });
  const stepTimeline = {
    records: [
      { id: 's1', type: 'Stage', name: 'Build', order: 1 },
      { id: 's2', type: 'Stage', name: 'Deploy', order: 2 },
      { id: 'j1', parentId: 's1', type: 'Job', name: 'build' },
      { id: 'j2', parentId: 's2', type: 'Job', name: 'deploy' },
      task('t1', 'Checkout', 'j1', 12),
      task('t2', 'Checkout', 'j2', 20),
      task('t3', 'make deploy', 'j2', 21),
      task('t4', 'Skipped step', 'j2'),
    ],
  };
  const logText = ['\u001B[31mERROR timeout\u001B[0m', 'ok', 'Error rollback', 'done', ''].join(
    '\r\n',
  );
  const stepAz = (args: readonly string[]): string =>
    args.join(' ').includes('/timeline') ? JSON.stringify(stepTimeline) : '';

  it('resolves the step, filters case-insensitively and strips ANSI from the excerpt only', async () => {
    const world = createWorld({ az: stepAz, fileText: () => logText });
    await runRunLogsGet(
      ['--run-url', RUN_URL, '--step', 'MAKE DEPLOY', '--grep', 'error', '--tail', '1'],
      world.deps,
    );
    expect(json(world).logs).toEqual([
      {
        id: 21,
        step: 'MAKE DEPLOY',
        path: `${folder}/log-21.txt`,
        bytes: 4,
        matches: 2,
        truncated: true,
        excerpt: ['Error rollback'],
      },
    ]);
    expect(world.azCalls[1]?.join(' ')).toContain('/logs/21?');
  });

  it('caps the excerpt at 200 lines by default and reports the total', async () => {
    const lines = Array.from({ length: 300 }, (_, index) => `warn ${index}`).join('\n');
    const world = createWorld({ az: stepAz, fileText: () => lines });
    await runRunLogsGet(['--run-url', RUN_URL, '--log-ids', '5', '--grep', 'warn'], world.deps);
    const [log] = json(world).logs;
    expect(log).toMatchObject({ matches: 300, truncated: true });
    expect(log.excerpt).toHaveLength(200);
    expect(log.excerpt[0]).toBe('warn 0');
  });

  it('keeps the first lines with --max-lines and counts all lines without --grep', async () => {
    const world = createWorld({ az: stepAz, fileText: () => 'a\nb\nc\n' });
    await runRunLogsGet(['--run-url', RUN_URL, '--log-ids', '5', '--max-lines', '2'], world.deps);
    expect(json(world).logs[0]).toMatchObject({ lines: 3, truncated: true, excerpt: ['a', 'b'] });
  });

  it('lists the candidates when the step name matches several records, without downloading', async () => {
    const world = createWorld({ az: stepAz });
    await expect(
      runRunLogsGet(['--run-url', RUN_URL, '--step', 'Checkout'], world.deps),
    ).rejects.toThrow('matches 2 records: Build/build log 12; Deploy/deploy log 20');
    expect(world.azCalls).toHaveLength(1);
  });

  it('narrows an ambiguous step with --stage', async () => {
    const world = createWorld({ az: stepAz });
    await runRunLogsGet(
      ['--run-url', RUN_URL, '--step', 'Checkout', '--stage', 'build'],
      world.deps,
    );
    expect(json(world).logs).toEqual([
      { id: 12, step: 'Checkout', path: `${folder}/log-12.txt`, bytes: 4 },
    ]);
  });

  it('reports a step without a log as an error entry', async () => {
    const world = createWorld({ az: stepAz });
    await runRunLogsGet(['--run-url', RUN_URL, '--step', 'Skipped step'], world.deps);
    expect(json(world).logs).toEqual([{ step: 'Skipped step', error: 'step has no log' }]);
  });

  it.each([
    [['--step', 'Missing'], 'no timeline record named'],
    [['--step', 'make deploy', '--log-ids', '1'], 'Usage:'],
    [['--log-ids', '1', '--grep', '('], 'not a valid regular expression'],
    [['--log-ids', '1', '--tail', '2', '--max-lines', '3'], 'cannot be used together'],
    [['--log-ids', '1', '--tail', '0'], '--tail must be an integer'],
  ])('rejects %j', async (extra, message) => {
    const world = createWorld({ az: stepAz });
    await expect(runRunLogsGet(['--run-url', RUN_URL, ...extra], world.deps)).rejects.toThrow(
      message,
    );
    expect(world.azCalls.filter((call) => call.join(' ').includes('/logs/'))).toHaveLength(0);
  });
});

describe('tags-list', () => {
  const sha = (char: string): string => char.repeat(40);
  const pages = (list: Record<string, unknown>[][]) => {
    let index = 0;
    return (): string => {
      const page = list[index] ?? [];
      index += 1;
      const next =
        list[index] === undefined ? {} : { continuation_token: `refs/tags/next-${index}` };
      return JSON.stringify({ count: page.length, value: page, ...next });
    };
  };

  it('peels annotated tags, matches a commit prefix and follows the continuation token', async () => {
    const world = createWorld({
      az: pages([
        [{ name: 'refs/tags/svc-a/1.0.0', objectId: sha('1'), peeledObjectId: sha('a') }],
        [
          { name: 'refs/tags/svc-a/1.1.0', objectId: sha('2'), peeledObjectId: sha('b') },
          { name: 'refs/tags/svc-a/1.2.0', objectId: sha('b') },
        ],
      ]),
    });
    await runTagsList(
      ['--repo-url', REPO_URL, '--prefix', 'svc-a/', '--commit', 'bbbbbbb'],
      world.deps,
    );
    expect(json(world)).toMatchObject({
      repo: 'widgets',
      prefix: 'svc-a/',
      pages: 2,
      truncated: false,
      count: 2,
      tags: [
        { name: 'svc-a/1.1.0', objectId: sha('2'), commit: sha('b'), annotated: true },
        { name: 'svc-a/1.2.0', objectId: sha('b'), commit: sha('b'), annotated: false },
      ],
    });
    const second = world.azCalls[1]?.join(' ') ?? '';
    expect(second).toContain(
      'filter=tags/svc-a/ peelTags=true $top=1000 continuationToken=refs/tags/next-1',
    );
    expect(world.azCalls[0]).toEqual(
      expect.arrayContaining(['project=Widgets', 'repositoryId=widgets']),
    );
  });

  it('returns count 0 and exit code 0 when nothing matches', async () => {
    const world = createWorld({ az: pages([[{ name: 'refs/tags/x', objectId: sha('1') }]]) });
    expect(await runTagsList(['--repo-url', REPO_URL, '--commit', sha('9')], world.deps)).toBe(0);
    expect(json(world)).toMatchObject({ count: 0, tags: [], truncated: false });
  });

  it('flags a truncated listing after the page limit', async () => {
    const endless = (): string =>
      JSON.stringify({ count: 0, value: [], continuation_token: 'refs/tags/more' });
    const world = createWorld({ az: endless });
    await runTagsList(['--repo-url', REPO_URL, '--prefix', 'x'], world.deps);
    expect(json(world)).toMatchObject({ pages: 50, truncated: true });
  });

  it.each([
    [[], 'pass --prefix or --commit'],
    [['--commit', 'abc'], '--commit must be 7 to 40'],
    [['--commit', 'zzzzzzzz'], '--commit must be 7 to 40'],
  ])('rejects %j', async (extra, message) => {
    const world = createWorld({ az: () => '{}' });
    await expect(runTagsList(['--repo-url', REPO_URL, ...extra], world.deps)).rejects.toThrow(
      message,
    );
    expect(world.azCalls).toHaveLength(0);
  });
});

describe('repo-file-get', () => {
  const folder = '.tmp/get-azure-devops-contents/contoso-Widgets-widgets';
  const fileAz =
    (failFor: string[] = []) =>
    (args: readonly string[]): string => {
      const uri = args[args.indexOf('--uri') + 1] ?? '';
      if (failFor.some((part) => uri.includes(part))) return failing('404 not found')();
      return '';
    };

  it('keeps the repo path under the run folder (default branch)', async () => {
    const world = createWorld({ az: fileAz() });
    await runRepoFileGet(['--repo-url', REPO_URL, '--path', '/svc/pipeline-tst.yml'], world.deps);
    expect(json(world)).toMatchObject({
      path: 'svc/pipeline-tst.yml',
      refType: 'default-branch',
      file: `${folder}/svc/pipeline-tst.yml`,
      bytes: 4,
    });
    expect(world.azCalls[0]?.join(' ')).toContain(
      'items?path=%2Fsvc%2Fpipeline-tst.yml&download=true',
    );
  });

  it('treats 40 hex characters as a commit', async () => {
    const world = createWorld({ az: fileAz() });
    await runRepoFileGet(
      ['--repo-url', REPO_URL, '--path', 'a.md', '--ref', 'a'.repeat(40)],
      world.deps,
    );
    expect(world.azCalls).toHaveLength(1);
    expect(world.azCalls[0]?.join(' ')).toContain('versionType=commit');
  });

  it('tries a branch first and then a tag', async () => {
    const world = createWorld({ az: fileAz(['versionType=branch']) });
    await runRepoFileGet(
      ['--repo-url', REPO_URL, '--path', 'a.md', '--ref', 'svc/1.0.0'],
      world.deps,
    );
    expect(json(world)).toMatchObject({ refType: 'tag', ref: 'svc/1.0.0' });
    expect(world.azCalls).toHaveLength(2);
    expect(world.removed).toEqual([`${folder}/a.md`]);
  });

  it('names the repository when no ref can read the file', async () => {
    const world = createWorld({ az: fileAz(['items?']) });
    await expect(
      runRepoFileGet(['--repo-url', REPO_URL, '--path', 'a.md', '--ref', 'nope'], world.deps),
    ).rejects.toThrow('file not readable in widgets: a.md at nope (404 not found');
  });

  it('removes a file over 10 MB and fails', async () => {
    const world = createWorld({ az: fileAz(), downloadSize: () => 11 * 1024 * 1024 });
    await expect(
      runRepoFileGet(['--repo-url', REPO_URL, '--path', 'big.bin'], world.deps),
    ).rejects.toThrow('larger than 10 MB');
    expect(world.removed).toEqual([`${folder}/big.bin`]);
  });

  it('fails when the download writes no file', async () => {
    const world = createWorld({
      az: fileAz(),
      downloadSize: (file) => (file.endsWith('never') ? 1 : undefined),
    });
    await expect(
      runRepoFileGet(['--repo-url', REPO_URL, '--path', 'a.md'], world.deps),
    ).rejects.toThrow('download produced no file');
  });

  it.each([['../secret'], ['a/../../b'], ['/'], ['']])('rejects path %j', async (value) => {
    const world = createWorld({ az: fileAz() });
    await expect(
      runRepoFileGet(['--repo-url', REPO_URL, '--path', value], world.deps),
    ).rejects.toThrow();
    expect(world.azCalls).toHaveLength(0);
  });
});

describe('environments-list', () => {
  const environments = {
    value: [
      { id: 1, name: 'payments-prd', lastModifiedBy: { displayName: 'Ana' } },
      { id: 2, name: 'payments-tst' },
      { id: 3, name: 'orders-prd' },
    ],
  };

  it('filters by substring on the client and caps at --limit', async () => {
    const world = createWorld({ az: azFor(() => environments) });
    await runEnvironmentsList(
      ['--project-url', PROJECT, '--name', 'PRD', '--limit', '1'],
      world.deps,
    );
    const output = json(world);
    expect(output).toMatchObject({ total: 2, returned: 1, truncated: true, mayHaveMore: false });
    expect(output.environments[0]).toMatchObject({ id: 1, lastModifiedBy: 'Ana' });
    expect(world.azCalls[0]?.join(' ')).toContain('$top=1000');
  });

  it('flags a full page as possibly incomplete', async () => {
    const full = {
      value: Array.from({ length: 1000 }, (_, index) => ({ id: index, name: `e${index}` })),
    };
    const world = createWorld({ az: azFor(() => full) });
    await runEnvironmentsList(['--project-url', PROJECT], world.deps);
    expect(json(world).mayHaveMore).toBe(true);
  });
});

describe('environment-deployments-list', () => {
  const deployments = {
    value: [
      {
        id: 5,
        environmentId: 77,
        definition: { id: 12, name: 'payments-prd' },
        owner: { id: 9001, name: '20260101.2' },
        stageName: 'DeployProd',
        jobName: 'Deploy',
        result: 'failed',
        finishTime: '2026-01-01T10:05:00Z',
      },
      { id: 4, owner: { name: 'no-id' } },
      { id: 3 },
    ],
  };
  const handler: Handler = (uri) =>
    uri.includes('environmentdeploymentrecords')
      ? deployments
      : { value: [{ id: 77, name: 'Payments-PRD' }] };

  it('record matches confirmed example (acceptance); a failed deployment is kept', async () => {
    const world = createWorld({ az: azFor(handler) });
    await runEnvironmentDeploymentsList(
      ['--project-url', PROJECT, '--environment', 'payments-prd', '--top', '3'],
      world.deps,
    );
    const output = json(world);
    expect(output.environment).toEqual({ id: 77, name: 'Payments-PRD' });
    expect(output.deployments[0]).toMatchObject({
      pipeline: { id: 12, name: 'payments-prd' },
      run: { id: 9001, number: '20260101.2', url: RUN_URL },
      stage: 'DeployProd',
      job: 'Deploy',
      result: 'failed',
      finishTime: '2026-01-01T10:05:00Z',
    });
    expect(output.deployments[1].run.url).toBeNull();
    expect(output.deployments[2]).toMatchObject({ pipeline: null, run: null });
    expect(world.azCalls.at(-1)?.join(' ')).toContain(
      '/environments/77/environmentdeploymentrecords?top=3',
    );
  });

  it('accepts an environment id without looking it up', async () => {
    const world = createWorld({ az: azFor(handler) });
    await runEnvironmentDeploymentsList(
      ['--project-url', PROJECT, '--environment-id', '77'],
      world.deps,
    );
    expect(world.azCalls).toHaveLength(1);
    expect(json(world).environment).toEqual({ id: 77, name: null });
  });

  it('fails when the environment name is not an exact match', async () => {
    const world = createWorld({
      az: azFor(() => ({ value: [{ id: 1, name: 'payments-prd-2' }] })),
    });
    await expect(
      runEnvironmentDeploymentsList(
        ['--project-url', PROJECT, '--environment', 'payments-prd'],
        world.deps,
      ),
    ).rejects.toThrow(/environment not found/);
  });

  it.each([
    [['--project-url', PROJECT]],
    [['--project-url', PROJECT, '--environment', 'a', '--environment-id', '1']],
    [['--environment', 'a']],
    [['--project-url', PROJECT, '--environment-id', 'x']],
  ])('rejects %j', async (argv) => {
    const world = createWorld({ az: azFor(handler) });
    await expect(runEnvironmentDeploymentsList(argv, world.deps)).rejects.toThrow();
  });
});

describe('run-approvals-list', () => {
  it('joins timeline approvals with their approval records and lists other checks', async () => {
    const world = createWorld({
      az: azFor((uri) =>
        uri.includes('/timeline')
          ? timeline
          : {
              value: [
                {
                  id: 'ap-1',
                  status: 'pending',
                  minRequiredApprovers: 1,
                  executionOrder: 'anyOrder',
                  instructions: 'Ask first',
                  steps: [
                    { order: 1, assignedApprover: { displayName: 'Team A' }, status: 'pending' },
                  ],
                },
              ],
            },
      ),
    });
    await runRunApprovalsList(['--run-url', RUN_URL], world.deps);
    const output = json(world);
    expect(output.approvals).toHaveLength(1);
    expect(output.approvals[0]).toMatchObject({
      id: 'ap-1',
      stage: 'DeployProd',
      status: 'pending',
      instructions: 'Ask first',
      steps: [{ assignedApprover: 'Team A', status: 'pending', actualApprover: null }],
    });
    expect(output.checks).toEqual([
      {
        type: 'Checkpoint.TaskCheck',
        name: 'Business hours',
        stage: 'DeployProd',
        state: 'pending',
        result: null,
      },
    ]);
    expect(world.azCalls.at(-1)?.join(' ')).toContain('approvalIds=ap-1&$expand=steps');
  });

  it('skips the approvals request when the run has none', async () => {
    const world = createWorld({ az: azFor(() => ({ records: [] })) });
    await runRunApprovalsList(['--run-url', RUN_URL], world.deps);
    expect(json(world)).toMatchObject({ approvals: [], checks: [] });
    expect(world.azCalls).toHaveLength(1);
  });
});

describe('run-logs-get', () => {
  const folder = '.tmp/get-azure-devops-contents/contoso-Widgets-9001';

  it('downloads the chosen logs into the run folder', async () => {
    const world = createWorld({ az: () => '' });
    await runRunLogsGet(['--run-url', RUN_URL, '--log-ids', '12,14,12'], world.deps);
    expect(json(world)).toEqual({
      org: 'contoso',
      project: 'Widgets',
      runId: 9001,
      dir: folder,
      logs: [
        { id: 12, path: `${folder}/log-12.txt`, bytes: 4 },
        { id: 14, path: `${folder}/log-14.txt`, bytes: 4 },
      ],
    });
    expect(world.azCalls[0]?.join(' ')).toContain('/build/builds/9001/logs/12?api-version=7.1');
  });

  it('reports failures, oversize logs and missing files per log', async () => {
    const world = createWorld({
      az: (args) => {
        if (args.join(' ').includes('/logs/1?')) return failing('404 gone')();
        return '';
      },
      downloadSize: (file) => {
        if (file.endsWith('log-2.txt')) return 11 * 1024 * 1024;
        return file.endsWith('log-3.txt') ? undefined : 4;
      },
    });
    await runRunLogsGet(['--run-url', RUN_URL, '--log-ids', '1,2,3'], world.deps);
    const { logs } = json(world);
    expect(logs[0]).toMatchObject({ id: 1, error: expect.stringContaining('404') });
    expect(logs[1]).toEqual({ id: 2, error: 'log is larger than 10 MB' });
    expect(logs[2]).toEqual({ id: 3, error: 'download produced no file' });
    expect(world.removed).toEqual([`${folder}/log-2.txt`]);
  });

  it.each([
    [['--log-ids', '1', '--output-dir', '/tmp/x']],
    [['--log-ids', '1', '--output-dir', '.tmp/get-azure-devops-contents/../../x']],
    [['--log-ids', '1', '--output-dir', '.tmp/other']],
    [['--log-ids', '1,a']],
    [['--log-ids', Array.from({ length: 51 }, (_, index) => index).join(',')]],
    [[]],
  ])('rejects %j', async (extra) => {
    const world = createWorld({ az: () => '' });
    await expect(runRunLogsGet(['--run-url', RUN_URL, ...extra], world.deps)).rejects.toThrow();
    expect(world.azCalls).toHaveLength(0);
  });

  it('accepts an output dir inside the allowed root', async () => {
    const world = createWorld({ az: () => '' });
    await runRunLogsGet(
      [
        '--run-url',
        RUN_URL,
        '--log-ids',
        '1',
        '--output-dir',
        '.tmp/get-azure-devops-contents/mine',
      ],
      world.deps,
    );
    expect(json(world).dir).toBe('.tmp/get-azure-devops-contents/mine');
  });
});

describe('--help (agentme-edr-104)', () => {
  it.each([
    ['environment-deployments-list', runEnvironmentDeploymentsList],
    ['environments-list', runEnvironmentsList],
    ['pipeline-get', runPipelineGet],
    ['pipelines-search', runPipelinesSearch],
    ['repo-file-get', runRepoFileGet],
    ['run-approvals-list', runRunApprovalsList],
    ['run-get', runRunGet],
    ['run-logs-get', runRunLogsGet],
    ['run-timeline', runRunTimeline],
    ['runs-list', runRunsList],
    ['tags-list', runTagsList],
  ])('%s prints usage and examples to stdout, exits 0 and makes no az call', async (name, run) => {
    const world = createWorld();
    expect(await run(['--help'], world.deps)).toBe(0);
    expect(world.stdout.join('')).toContain(`Usage: ${name} `);
    expect(world.stdout.join('')).toContain(`Examples:\n  ${name} `);
    expect(world.stderr).toEqual([]);
    expect(world.azCalls).toEqual([]);
  });
});
