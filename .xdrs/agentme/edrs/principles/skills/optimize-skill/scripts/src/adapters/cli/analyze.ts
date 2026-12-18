// Prints the digest of the latest skill execution as JSON. See ../../../../SKILL.md.
import { runAnalyze } from '../../app/analyze';

import { defaultDeps, runCli } from './deps';

const main = async (): Promise<void> => {
  process.exitCode = await runCli(runAnalyze, process.argv.slice(2), defaultDeps());
};

if (require.main === module) {
  void main();
}
