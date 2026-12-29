// Builds actions.json, chat.md and actions.md of the run. See ../../../../SKILL.md.
import { runBuild } from '../../app/build';

import { defaultDeps, runCli } from './deps';

const USAGE =
  'build.ts --out-dir <run-dir> [--previous <actions.json|run-dir>] [--placeholders] [--max-rows <n>]';

const main = async (): Promise<void> => {
  process.exitCode = await runCli(runBuild, process.argv.slice(2), defaultDeps(), USAGE);
};

if (require.main === module) {
  void main();
}
