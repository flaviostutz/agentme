// Sets PR thread statuses from a JSON items file. See ../../../../SKILL.md.
import { runBatchCommand } from '../../app/batch';
import { prThreadStatusSet } from '../../app/pr-handlers';

import { defaultDeps, runCli } from './deps';

const main = async (): Promise<void> => {
  process.exitCode = await runCli(
    async (argv, deps) =>
      runBatchCommand(argv, prThreadStatusSet, deps, {
        usage:
          'pr-thread-status-set [--input <items.json>]\n  Items (JSON array, stdin without --input): { "prUrl", "commentId", "status" }; status: active|pending|fixed|wontFix|closed|byDesign',
        examples: [
          'pr-thread-status-set --input items.json',
          `echo '[{"prUrl":"https://dev.azure.com/contoso/Widgets/_git/widgets-api/pullrequest/1029","commentId":"thread-comment/12.1","status":"fixed"}]' | pr-thread-status-set`,
        ],
      }),
    process.argv.slice(2),
    defaultDeps(),
  );
};

if (require.main === module) {
  void main();
}
