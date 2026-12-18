// Searches YAML pipelines of an Azure DevOps repository or project as JSON. See ../../../../SKILL.md.
import { runPipelinesSearch } from '../../app/pipelines-search';

import { defaultDeps, runCli } from './deps';

const main = async (): Promise<void> => {
  process.exitCode = await runCli(runPipelinesSearch, process.argv.slice(2), defaultDeps());
};

if (require.main === module) {
  void main();
}
