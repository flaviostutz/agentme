// Prints the version signals, resources and artifacts of one Azure DevOps pipeline run as JSON. See ../../../../SKILL.md.
import { runRunGet } from '../../app/run-get';

import { defaultDeps, runCli } from './deps';

const main = async (): Promise<void> => {
  process.exitCode = await runCli(runRunGet, process.argv.slice(2), defaultDeps());
};

if (require.main === module) {
  void main();
}
