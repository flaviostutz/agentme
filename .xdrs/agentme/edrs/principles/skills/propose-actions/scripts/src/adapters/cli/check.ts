// Checks that actions.json covers every pending finding exactly once. See ../../../../SKILL.md.
import { runCheck } from '../../app/check';

import { defaultDeps, runCli } from './deps';

const USAGE = 'check.ts --out-dir <run-dir> [--actions <actions.json>]';

const main = async (): Promise<void> => {
  process.exitCode = await runCli(runCheck, process.argv.slice(2), defaultDeps(), USAGE);
};

if (require.main === module) {
  void main();
}
