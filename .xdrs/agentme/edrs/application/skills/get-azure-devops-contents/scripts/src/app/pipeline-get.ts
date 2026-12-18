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

// Reads one pipeline definition: YAML file, repository, triggers, tags and variables.
export const runPipelineGet = async (argv: readonly string[], deps: Deps): Promise<number> => {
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
    repository: definition.repository
      ? {
          id: definition.repository.id ?? null,
          name: definition.repository.name ?? null,
          type: definition.repository.type ?? null,
          defaultBranch: definition.repository.defaultBranch ?? null,
        }
      : null,
    tags: definition.tags ?? [],
    triggers: definition.triggers ?? [],
    variables: variablesOf(definition.variables),
  };
  deps.output.out(`${JSON.stringify(record, null, 2)}\n`);
  return 0;
};
