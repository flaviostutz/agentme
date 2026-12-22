import { DEFAULT_RUNS, MAX_RUNS } from '../shared/constants';
import { usageError } from '../shared/errors';
import { printHelpIfRequested } from '../shared/skill-commons';

import {
  enumOption,
  intOption,
  optionalString,
  type ParsedArgs,
  parseArgs,
  requireString,
} from './args';
import { displayName, errorText, readTimeline, runWebUrl, type Stage, stagesOf } from './pipelines';
import type { Deps } from './ports';
import { restValues } from './rest';
import { parsePipelineUrl } from './urls';

const USAGE =
  'runs-list --pipeline-url <url> [--top <1-200>] [--branch <name>] [--result <result>] [--status <status>] [--since <date>]';
const RESULTS = ['succeeded', 'failed', 'canceled', 'partiallySucceeded'] as const;
const STATUSES = [
  'all',
  'completed',
  'inProgress',
  'notStarted',
  'cancelling',
  'postponed',
] as const;

type Build = {
  id: number;
  buildNumber: string;
  status?: string;
  result?: string;
  sourceBranch?: string;
  sourceVersion?: string;
  reason?: string;
  queueTime?: string;
  startTime?: string;
  finishTime?: string;
  requestedFor?: unknown;
  tags?: string[];
};

const sinceIso = (raw: string): string => {
  const time = Date.parse(raw);
  if (Number.isNaN(time)) throw usageError(`--since is not a valid date: ${raw}`);
  return new Date(time).toISOString();
};

type Filters = { top: number; branch?: string; result?: string; status?: string; since?: string };

const filtersOf = (parsed: ParsedArgs): Filters => {
  const since = optionalString(parsed, 'since');
  return {
    top: intOption(parsed, 'top', { min: 1, max: MAX_RUNS, fallback: DEFAULT_RUNS }),
    branch: optionalString(parsed, 'branch'),
    result: enumOption(parsed, 'result', RESULTS),
    status: enumOption(parsed, 'status', STATUSES),
    since: since === undefined ? undefined : sinceIso(since),
  };
};

const branchRef = (branch: string | undefined): string | undefined => {
  if (branch === undefined || branch.startsWith('refs/')) return branch;
  return `refs/heads/${branch}`;
};

const buildsQuery = (pipelineId: number, filters: Filters): string => {
  const { top, branch, result, status, since } = filters;
  const parts: [string, string | undefined][] = [
    ['definitions', String(pipelineId)],
    ['$top', String(top)],
    ['queryOrder', 'queueTimeDescending'],
    ['branchName', branchRef(branch)],
    ['resultFilter', result],
    ['statusFilter', status],
    ['minTime', since],
  ];
  return parts
    .flatMap(([key, value]) => (value === undefined ? [] : [`${key}=${encodeURIComponent(value)}`]))
    .join('&');
};

// Lists the most recent runs of a pipeline with their stages; one timeline request per run.
export const runRunsList = async (argv: readonly string[], deps: Deps): Promise<number> => {
  if (
    printHelpIfRequested(
      argv,
      USAGE,
      deps.output,
      'runs-list --pipeline-url "https://dev.azure.com/contoso/Widgets/_build?definitionId=12" --top 5',
    )
  )
    return 0;
  const parsed = parseArgs(argv);
  const ref = parsePipelineUrl(requireString(parsed, 'pipeline-url', USAGE));
  const filters = filtersOf(parsed);
  const builds = await restValues<Build>(
    deps.az,
    `${ref.apiBase}/build/builds?${buildsQuery(ref.pipelineId, filters)}`,
  );

  const runs: unknown[] = [];
  // Sequential on purpose: one request at a time keeps to the fair-use cap (agentme-edr-129).
  for (const [index, build] of builds.entries()) {
    deps.output.err(`runs-list: stages ${index + 1}/${builds.length}\n`);
    const stages = await stagesFor(deps, ref, build.id);
    runs.push({
      id: build.id,
      number: build.buildNumber,
      status: build.status ?? null,
      result: build.result ?? null,
      branch: build.sourceBranch ?? null,
      commit: build.sourceVersion ?? null,
      reason: build.reason ?? null,
      queueTime: build.queueTime ?? null,
      startTime: build.startTime ?? null,
      finishTime: build.finishTime ?? null,
      requestedFor: displayName(build.requestedFor),
      tags: build.tags ?? [],
      url: runWebUrl(ref, build.id),
      ...stages,
    });
  }
  deps.output.out(
    `${JSON.stringify({ org: ref.org, project: ref.projectName, pipelineId: ref.pipelineId, count: runs.length, runs }, null, 2)}\n`,
  );
  return 0;
};

// A run whose timeline is gone (retention) keeps its row with stages null.
const stagesFor = async (
  deps: Deps,
  ref: Parameters<typeof readTimeline>[1],
  runId: number,
): Promise<{ stages: Stage[] | null; stagesError?: string }> => {
  try {
    return { stages: stagesOf(await readTimeline(deps.az, ref, runId)) };
  } catch (error) {
    return { stages: null, stagesError: errorText(error) };
  }
};
