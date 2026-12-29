import { DEFAULT_SEARCH_LIMIT } from '../shared/constants';
import { usageError } from '../shared/errors';
import { printHelpIfRequested } from '../shared/skill-commons';

import { intOption, optionalString, parseArgs } from './args';
import { pipelineWebUrl } from './pipelines';
import type { Deps } from './ports';
import { restGet, restValues } from './rest';
import { parseProjectUrl, parseRepoUrl, type ProjectRef } from './urls';

const USAGE =
  'pipelines-search (--repo-url <url> | --project-url <url>) [--project <name>] [--name <text>] [--yaml-path <text>] [--limit <n>]';
const YAML_PROCESS = 2;

type Definition = {
  id: number;
  name: string;
  path?: string;
  queueStatus?: string;
  process?: { type?: number; yamlFilename?: string };
  repository?: { id?: string; name?: string; type?: string };
};

// Finds YAML pipelines of a repository or of a whole project; --name filters on the server, --yaml-path in the script.
export const runPipelinesSearch = async (argv: readonly string[], deps: Deps): Promise<number> => {
  if (
    printHelpIfRequested(
      argv,
      USAGE,
      deps.output,
      'pipelines-search --repo-url https://dev.azure.com/contoso/Widgets/_git/widgets-api',
      'pipelines-search --project-url https://dev.azure.com/contoso/Widgets --name deploy',
    )
  )
    return 0;
  const parsed = parseArgs(argv);
  const repoUrl = optionalString(parsed, 'repo-url');
  const projectUrl = optionalString(parsed, 'project-url');
  if ((repoUrl === undefined) === (projectUrl === undefined)) {
    throw usageError(`Usage: ${USAGE}`);
  }
  const projectOverride = optionalString(parsed, 'project');
  if (projectUrl !== undefined && projectOverride !== undefined) {
    throw usageError('--project only applies with --repo-url');
  }
  const limit = intOption(parsed, 'limit', { min: 1, max: 5000, fallback: DEFAULT_SEARCH_LIMIT });
  const name = optionalString(parsed, 'name');
  const yamlPath = optionalString(parsed, 'yaml-path')?.toLowerCase();

  const repoRef = repoUrl === undefined ? undefined : parseRepoUrl(repoUrl);
  const home: ProjectRef = repoRef ?? parseProjectUrl(projectUrl ?? '');
  const repository = repoRef
    ? await restGet<{ id: string; name: string }>(
        deps.az,
        `${home.apiBase}/git/repositories/${repoRef.repo}`,
      )
    : undefined;
  const searchRef =
    projectOverride === undefined
      ? home
      : parseProjectUrl(`${home.orgUrl}/${encodeURIComponent(projectOverride)}`);

  const query = [
    'includeAllProperties=true',
    ...(repository ? [`repositoryId=${repository.id}`, 'repositoryType=TfsGit'] : []),
    ...(name === undefined ? [] : [`name=${encodeURIComponent(`*${name}*`)}`]),
  ].join('&');
  const found = await restValues<Definition>(
    deps.az,
    `${searchRef.apiBase}/build/definitions?${query}`,
  );
  const matches = found
    .filter((definition) => definition.process?.type === YAML_PROCESS)
    .filter(
      (definition) =>
        yamlPath === undefined ||
        (definition.process?.yamlFilename ?? '').toLowerCase().includes(yamlPath),
    );
  const output = {
    org: searchRef.org,
    project: searchRef.projectName,
    repository: repository ? { id: repository.id, name: repository.name } : null,
    total: matches.length,
    returned: Math.min(matches.length, limit),
    truncated: matches.length > limit,
    pipelines: matches.slice(0, limit).map((definition) => ({
      id: definition.id,
      name: definition.name,
      folder: definition.path ?? null,
      yamlFilename: definition.process?.yamlFilename ?? null,
      repository: definition.repository
        ? {
            id: definition.repository.id ?? null,
            name: definition.repository.name ?? null,
            type: definition.repository.type ?? null,
          }
        : null,
      queueStatus: definition.queueStatus ?? null,
      url: pipelineWebUrl(searchRef, definition.id),
    })),
  };
  deps.output.out(`${JSON.stringify(output, null, 2)}\n`);
  return 0;
};
