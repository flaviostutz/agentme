// Runs a hints provider for the pending hints of the run. See ../../../../SKILL.md.
import { FETCH_USAGE, runFetchHints } from '../../app/fetch-hints';

import { defaultDeps, runCli } from './deps';

const main = async (): Promise<void> => {
  process.exitCode = await runCli(runFetchHints, process.argv.slice(2), defaultDeps(), FETCH_USAGE);
};

if (require.main === module) {
  void main();
}
