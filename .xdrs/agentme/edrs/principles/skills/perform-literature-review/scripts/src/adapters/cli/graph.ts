// Entry point for graph. See ../../../../SKILL.md.
import { runGraph } from '../../app/graph';

import { defaultDeps, runCli } from './deps';

const main = async (): Promise<void> => {
  process.exitCode = await runCli(runGraph, process.argv.slice(2), defaultDeps());
};

if (require.main === module) {
  void main();
}
