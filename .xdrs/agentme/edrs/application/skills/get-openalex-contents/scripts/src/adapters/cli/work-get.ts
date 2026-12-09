// Prints the work-get result as JSON. See ../../../../SKILL.md.
import { runWorkGet } from '../../app/commands';

import { defaultDeps, runCli } from './deps';

const main = async (): Promise<void> => {
  process.exitCode = await runCli(runWorkGet, process.argv.slice(2), defaultDeps());
};

if (require.main === module) {
  void main();
}
