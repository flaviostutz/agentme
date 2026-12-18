// Updates issue title and body from a JSON items file. See ../../../../SKILL.md.
import { runBatchCommand } from '../../app/batch';
import { issueUpdate } from '../../app/issue-handlers';

import { defaultDeps, runCli } from './deps';

const main = async (): Promise<void> => {
  process.exitCode = await runCli(
    async (argv, deps) => runBatchCommand(argv, issueUpdate, deps),
    process.argv.slice(2),
    defaultDeps(),
  );
};

if (require.main === module) {
  void main();
}
