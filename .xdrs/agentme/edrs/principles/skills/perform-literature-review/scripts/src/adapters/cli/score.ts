// Entry point for score. See ../../../../SKILL.md.
import { runScore } from '../../app/scoring';

import { defaultDeps, runCli } from './deps';

const main = async (): Promise<void> => {
  process.exitCode = await runCli(runScore, process.argv.slice(2), defaultDeps());
};

if (require.main === module) {
  void main();
}
