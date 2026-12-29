import { DEFAULT_RECORDS, MAX_RECORDS } from '../shared/constants';
import { usageError } from '../shared/errors';
import { printHelpIfRequested } from '../shared/skill-commons';

import { nn } from './pipelines';
import { intOption, optionalString, parseArgs } from './args';
import type { Deps } from './ports';
import { restValues } from './rest';
import { parseProjectUrl } from './urls';

const USAGE =
  'environment-deployments-list --project-url <url> (--environment <name> | --environment-id <id>) [--top <1-200>]';

type Deployment = {
  id: number;
  environmentId?: number;
  definition?: { id?: number; name?: string };
  owner?: { id?: number; name?: string; _links?: { web?: { href?: string } } };
  stageName?: string;
  jobName?: string;
  stageAttempt?: number;
  jobAttempt?: number;
  planType?: string;
  result?: string;
  queueTime?: string;
  startTime?: string;
  finishTime?: string;
};

// Lists the deployments recorded on one Environment, newest first, each pointing at the run that deployed.
export const runEnvironmentDeploymentsList = async (
  argv: readonly string[],
  deps: Deps,
): Promise<number> => {
  if (
    printHelpIfRequested(
      argv,
      USAGE,
      deps.output,
      'environment-deployments-list --project-url https://dev.azure.com/contoso/Widgets --environment production',
    )
  )
    return 0;
  const parsed = parseArgs(argv);
  const projectUrl = optionalString(parsed, 'project-url');
  const environment = optionalString(parsed, 'environment');
  const environmentIdRaw = optionalString(parsed, 'environment-id');
  if (
    projectUrl === undefined ||
    (environment === undefined) === (environmentIdRaw === undefined)
  ) {
    throw usageError(`Usage: ${USAGE}`);
  }
  const ref = parseProjectUrl(projectUrl);
  const top = intOption(parsed, 'top', { min: 1, max: MAX_RECORDS, fallback: DEFAULT_RECORDS });
  const environmentId = await resolveEnvironment(deps, ref.apiBase, environment, environmentIdRaw);
  const records = await restValues<Deployment>(
    deps.az,
    `${ref.apiBase}/distributedtask/environments/${environmentId.id}/environmentdeploymentrecords?top=${top}`,
  );
  const output = {
    org: ref.org,
    project: ref.projectName,
    environment: environmentId,
    count: records.length,
    deployments: records.map((record) => deploymentRow(record, ref.webBase)),
  };
  deps.output.out(`${JSON.stringify(output, null, 2)}\n`);
  return 0;
};

const deploymentRow = (record: Deployment, webBase: string): Record<string, unknown> => ({
  id: record.id,
  result: nn(record.result),
  stage: nn(record.stageName),
  stageAttempt: nn(record.stageAttempt),
  job: nn(record.jobName),
  jobAttempt: nn(record.jobAttempt),
  planType: nn(record.planType),
  queueTime: nn(record.queueTime),
  startTime: nn(record.startTime),
  finishTime: nn(record.finishTime),
  pipeline: record.definition
    ? { id: nn(record.definition.id), name: nn(record.definition.name) }
    : null,
  run: record.owner
    ? {
        id: nn(record.owner.id),
        number: nn(record.owner.name),
        url:
          record.owner.id === undefined
            ? null
            : `${webBase}/_build/results?buildId=${record.owner.id}`,
      }
    : null,
});

const resolveEnvironment = async (
  deps: Deps,
  apiBase: string,
  name: string | undefined,
  idRaw: string | undefined,
): Promise<{ id: number; name: string | null }> => {
  if (idRaw !== undefined) {
    if (!/^\d+$/.test(idRaw)) throw usageError('--environment-id must be a number');
    return { id: Number(idRaw), name: null };
  }
  const found = await restValues<{ id: number; name: string }>(
    deps.az,
    `${apiBase}/distributedtask/environments?name=${encodeURIComponent(name ?? '')}`,
  );
  const match = found.find((item) => item.name.toLowerCase() === (name ?? '').toLowerCase());
  if (!match) {
    throw usageError(`environment not found: ${name} (list them with environments-list --name)`);
  }
  return { id: match.id, name: match.name };
};
