// Lists the deployments recorded on one Azure DevOps Environment as JSON. See ../../../../SKILL.md.
import { runEnvironmentDeploymentsList } from '../../app/environment-deployments-list';

import { defaultDeps, runCli } from './deps';

const main = async (): Promise<void> => {
  process.exitCode = await runCli(
    runEnvironmentDeploymentsList,
    process.argv.slice(2),
    defaultDeps(),
  );
};

if (require.main === module) {
  void main();
}
