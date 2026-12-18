// Lists the Environments of an Azure DevOps project as JSON. See ../../../../SKILL.md.
import { runEnvironmentsList } from '../../app/environments-list';

import { defaultDeps, runCli } from './deps';

const main = async (): Promise<void> => {
  process.exitCode = await runCli(runEnvironmentsList, process.argv.slice(2), defaultDeps());
};

if (require.main === module) {
  void main();
}
