import { printHelpIfRequested } from '../shared/skill-commons';

import { parseArgs, requireString } from './args';
import { displayName, pipelineWebUrl, variablesOf } from './pipelines';
import type { Deps } from './ports';
import { restGet } from './rest';
import { parsePipelineUrl } from './urls';

const USAGE = 'pipeline-get --pipeline-url <url>';

type Definition = {
  id: number;
  name: string;
  path?: string;
  revision?: number;
  queueStatus?: string;
  createdDate?: string;
  authoredBy?: unknown;
  tags?: string[];
  triggers?: unknown[];
  process?: { type?: number; yamlFilename?: string };
  repository?: { id?: string; name?: string; type?: string; defaultBranch?: string };
  variables?: Parameters<typeof variablesOf>[0];
};

const repositoryOf = (repository: Definition['repository']): object | null =>
  repository
    ? {
        id: repository.id ?? null,
        name: repository.name ?? null,
        type: repository.type ?? null,
        defaultBranch: repository.defaultBranch ?? null,
      }
    : null;

// Reads one pipeline definition: YAML file, repository, triggers, tags and variables.
export const runPipelineGet = async (argv: readonly string[], deps: Deps): Promise<number> => {
  if (
    printHelpIfRequested(
      argv,
      USAGE,
      deps.output,
      'pipeline-get --pipeline-url "https://dev.azure.com/contoso/Widgets/_build?definitionId=12"',
    )
  )
    return 0;
  const ref = parsePipelineUrl(requireString(parseArgs(argv), 'pipeline-url', USAGE));
  const definition = await restGet<Definition>(
    deps.az,
    `${ref.apiBase}/build/definitions/${ref.pipelineId}`,
  );
  const record = {
    url: pipelineWebUrl(ref, definition.id),
    org: ref.org,
    project: ref.projectName,
    id: definition.id,
    name: definition.name,
    folder: definition.path ?? null,
    revision: definition.revision ?? null,
    queueStatus: definition.queueStatus ?? null,
    createdDate: definition.createdDate ?? null,
    authoredBy: displayName(definition.authoredBy),
    processType: definition.process?.type ?? null,
    yamlFilename: definition.process?.yamlFilename ?? null,
    repository: repositoryOf(definition.repository),
    tags: definition.tags ?? [],
    triggers: definition.triggers ?? [],
    variables: variablesOf(definition.variables),
  };
  deps.output.out(`${JSON.stringify(record, null, 2)}\n`);
  return 0;
};
