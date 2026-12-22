// Prepares the detail of actions that were only listed. See ../../../../SKILL.md.
import { runRefine } from '../../app/refine';

import { defaultDeps, runCli } from './deps';

const USAGE = 'refine.ts --out-dir <run-dir> (--rows <positions> | --keys <keys> | --next <n>)';

const main = async (): Promise<void> => {
  process.exitCode = await runCli(runRefine, process.argv.slice(2), defaultDeps(), USAGE);
};

if (require.main === module) {
  void main();
}
