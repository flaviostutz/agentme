// Maps actions to work items already in the backlog when published.json was lost. See ../../../../SKILL.md.
import { RESYNC_USAGE, runResync } from '../../app/resync';

import { defaultDeps, runCli } from './deps';

const main = async (): Promise<void> => {
  process.exitCode = await runCli(runResync, RESYNC_USAGE, process.argv.slice(2), defaultDeps());
};

if (require.main === module) {
  void main();
}
