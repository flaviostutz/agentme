import { DEFAULT_SEARCH_LIMIT, MAX_ENVIRONMENTS } from '../shared/constants';
import { printHelpIfRequested } from '../shared/skill-commons';

import { displayName } from './pipelines';
import { intOption, optionalString, parseArgs, requireString } from './args';
import type { Deps } from './ports';
import { restValues } from './rest';
import { parseProjectUrl } from './urls';

const USAGE = 'environments-list --project-url <url> [--name <text>] [--limit <n>]';

type Environment = {
  id: number;
  name: string;
  description?: string;
  createdOn?: string;
  lastModifiedOn?: string;
  lastModifiedBy?: unknown;
};

// Lists ADO Environments of a project; the server only filters by exact name, so --name is a substring match done here.
export const runEnvironmentsList = async (argv: readonly string[], deps: Deps): Promise<number> => {
  if (
    printHelpIfRequested(
      argv,
      USAGE,
      deps.output,
      'environments-list --project-url https://dev.azure.com/contoso/Widgets --name prod',
    )
  )
    return 0;
  const parsed = parseArgs(argv);
  const ref = parseProjectUrl(requireString(parsed, 'project-url', USAGE));
  const name = optionalString(parsed, 'name')?.toLowerCase();
  const limit = intOption(parsed, 'limit', {
    min: 1,
    max: MAX_ENVIRONMENTS,
    fallback: DEFAULT_SEARCH_LIMIT,
  });
  const all = await restValues<Environment>(
    deps.az,
    `${ref.apiBase}/distributedtask/environments?$top=${MAX_ENVIRONMENTS}`,
  );
  const matches = all.filter(
    (environment) => name === undefined || environment.name.toLowerCase().includes(name),
  );
  const output = {
    org: ref.org,
    project: ref.projectName,
    total: matches.length,
    returned: Math.min(matches.length, limit),
    truncated: matches.length > limit,
    // A full page may hide more environments, because paging headers are not visible through az rest.
    mayHaveMore: all.length >= MAX_ENVIRONMENTS,
    environments: matches.slice(0, limit).map((environment) => ({
      id: environment.id,
      name: environment.name,
      description: environment.description ?? null,
      createdOn: environment.createdOn ?? null,
      lastModifiedOn: environment.lastModifiedOn ?? null,
      lastModifiedBy: displayName(environment.lastModifiedBy),
    })),
  };
  deps.output.out(`${JSON.stringify(output, null, 2)}\n`);
  return 0;
};
