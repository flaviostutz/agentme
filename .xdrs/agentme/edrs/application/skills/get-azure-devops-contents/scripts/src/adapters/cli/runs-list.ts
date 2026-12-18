// Lists recent runs of an Azure DevOps pipeline with their stages as JSON. See ../../../../SKILL.md.
import { runRunsList } from '../../app/runs-list';

import { defaultDeps, runCli } from './deps';

const main = async (): Promise<void> => {
  process.exitCode = await runCli(runRunsList, process.argv.slice(2), defaultDeps());
};

if (require.main === module) {
  void main();
}
