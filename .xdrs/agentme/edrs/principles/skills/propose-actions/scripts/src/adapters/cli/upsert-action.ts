// Validated insert or update of actions in the work-in-progress plan. See ../../../../SKILL.md.
import { runUpsert } from '../../app/upsert';

import { defaultDeps, runCli } from './deps';

const USAGE = 'upsert-action.ts --out-dir <run-dir> --file <action.json | actions.json>';

const main = async (): Promise<void> => {
  process.exitCode = await runCli(runUpsert, process.argv.slice(2), defaultDeps(), USAGE);
};

if (require.main === module) {
  void main();
}
