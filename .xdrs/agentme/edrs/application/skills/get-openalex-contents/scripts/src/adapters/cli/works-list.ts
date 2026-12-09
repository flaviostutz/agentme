// Prints the works-list result as JSON. See ../../../../SKILL.md.
import { runWorksList } from '../../app/commands';

import { defaultDeps, runCli } from './deps';

const main = async (): Promise<void> => {
  process.exitCode = await runCli(runWorksList, process.argv.slice(2), defaultDeps());
};

if (require.main === module) {
  void main();
}
