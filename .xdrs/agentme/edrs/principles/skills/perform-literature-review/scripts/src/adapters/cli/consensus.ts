// Entry point for consensus. See ../../../../SKILL.md.
import { runConsensus } from '../../app/consensus';

import { defaultDeps, runCli } from './deps';

const main = async (): Promise<void> => {
  process.exitCode = await runCli(runConsensus, process.argv.slice(2), defaultDeps());
};

if (require.main === module) {
  void main();
}
