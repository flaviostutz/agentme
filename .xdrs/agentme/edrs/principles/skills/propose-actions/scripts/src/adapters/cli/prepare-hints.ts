// Writes action-hints.json from rules per finding type and the rows a provider read. See ../../../../SKILL.md.
import { PREPARE_USAGE, runPrepareHints } from '../../app/prepare-hints';

import { defaultDeps, runCli } from './deps';

const main = async (): Promise<void> => {
  process.exitCode = await runCli(
    runPrepareHints,
    process.argv.slice(2),
    defaultDeps(),
    PREPARE_USAGE,
  );
};

if (require.main === module) {
  void main();
}
