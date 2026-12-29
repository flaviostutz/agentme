// Creates general PR threads from a JSON items file. See ../../../../SKILL.md.
import { runBatchCommand } from '../../app/batch';
import { prCommentCreate } from '../../app/pr-handlers';

import { defaultDeps, runCli } from './deps';

const main = async (): Promise<void> => {
  process.exitCode = await runCli(
    async (argv, deps) =>
      runBatchCommand(argv, prCommentCreate, deps, {
        usage:
          'pr-comment-create [--input <items.json>]\n  Items (JSON array, stdin without --input): { "prUrl", "body" }',
        examples: [
          'pr-comment-create --input items.json',
          `echo '[{"prUrl":"https://dev.azure.com/contoso/Widgets/_git/widgets-api/pullrequest/1029","body":"Looks good"}]' | pr-comment-create`,
        ],
      }),
    process.argv.slice(2),
    defaultDeps(),
  );
};

if (require.main === module) {
  void main();
}
