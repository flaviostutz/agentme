import { printHelpIfRequested } from '../shared/skill-commons';

import { parseArgs, requireString } from './args';
import { displayName, errorText, nn, runWebUrl, variablesOf } from './pipelines';
import type { Deps } from './ports';
import { restGet, restValues } from './rest';
import { parseRunUrl } from './urls';

const USAGE = 'run-get --run-url <url>';

type Build = {
  id: number;
  buildNumber?: string;
  status?: string;
  result?: string;
  reason?: string;
  sourceBranch?: string;
  sourceVersion?: string;
  queueTime?: string;
  startTime?: string;
  finishTime?: string;
  tags?: string[];
  requestedFor?: unknown;
  triggerInfo?: unknown;
  templateParameters?: unknown;
  definition?: { id?: number; name?: string };
  repository?: { id?: string; name?: string; type?: string };
};

type PipelineRun = {
  resources?: {
    repositories?: Record<string, { refName?: string; version?: string }>;
    pipelines?: Record<string, unknown>;
    containers?: Record<string, unknown>;
  };
  templateParameters?: unknown;
  variables?: Parameters<typeof variablesOf>[0];
};

type Artifact = { id?: number; name: string; resource?: { type?: string; data?: string } };

const optional = async <T>(
  notes: string[],
  label: string,
  read: () => Promise<T>,
): Promise<T | null> => {
  try {
    return await read();
  } catch (error) {
    notes.push(`${label} unavailable: ${errorText(error)}`);
    return null;
  }
};

const repositoriesOf = (run: PipelineRun | null): unknown[] =>
  Object.entries(run?.resources?.repositories ?? {}).map(([alias, item]) => ({
    alias,
    refName: nn(item.refName),
    version: nn(item.version),
  }));

// Reads every version signal of a run: build number, tags, commit, resources, parameters, variables and artifacts.
export const runRunGet = async (argv: readonly string[], deps: Deps): Promise<number> => {
  if (
    printHelpIfRequested(
      argv,
      USAGE,
      deps.output,
      'run-get --run-url "https://dev.azure.com/contoso/Widgets/_build/results?buildId=9001"',
    )
  )
    return 0;
  const ref = parseRunUrl(requireString(parseArgs(argv), 'run-url', USAGE));
  const build = await restGet<Build>(deps.az, `${ref.apiBase}/build/builds/${ref.runId}`);
  const notes: string[] = [];
  const pipelineId = build.definition?.id;
  const pipelineRun =
    pipelineId === undefined
      ? null
      : await optional(notes, 'pipeline run resources', async () =>
          restGet<PipelineRun>(deps.az, `${ref.apiBase}/pipelines/${pipelineId}/runs/${ref.runId}`),
        );
  const artifacts = await optional(notes, 'artifacts', async () =>
    restValues<Artifact>(deps.az, `${ref.apiBase}/build/builds/${ref.runId}/artifacts`),
  );
  // downloadUrl is dropped on purpose: artifacts are listed, never downloaded.
  const output = {
    url: runWebUrl(ref, build.id),
    org: ref.org,
    project: ref.projectName,
    id: build.id,
    number: nn(build.buildNumber),
    pipeline: build.definition
      ? { id: nn(build.definition.id), name: nn(build.definition.name) }
      : null,
    status: nn(build.status),
    result: nn(build.result),
    reason: nn(build.reason),
    branch: nn(build.sourceBranch),
    commit: nn(build.sourceVersion),
    queueTime: nn(build.queueTime),
    startTime: nn(build.startTime),
    finishTime: nn(build.finishTime),
    requestedFor: displayName(build.requestedFor),
    tags: build.tags ?? [],
    triggerInfo: nn(build.triggerInfo),
    templateParameters: pipelineRun?.templateParameters ?? nn(build.templateParameters),
    repositories: repositoriesOf(pipelineRun),
    pipelineResources: nn(pipelineRun?.resources?.pipelines),
    containerResources: nn(pipelineRun?.resources?.containers),
    variables: variablesOf(pipelineRun?.variables),
    artifacts: (artifacts ?? []).map((artifact) => ({
      id: nn(artifact.id),
      name: artifact.name,
      type: nn(artifact.resource?.type),
    })),
    notes,
  };
  deps.output.out(`${JSON.stringify(output, null, 2)}\n`);
  return 0;
};
