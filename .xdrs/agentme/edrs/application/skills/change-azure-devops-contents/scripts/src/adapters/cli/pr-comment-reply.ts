// Replies in PR threads from a JSON items file. See ../../../../SKILL.md.
import { runBatchCommand } from '../../app/batch';
import { prCommentReply } from '../../app/pr-handlers';

import { defaultDeps, runCli } from './deps';

const main = async (): Promise<void> => {
  process.exitCode = await runCli(
    async (argv, deps) =>
      runBatchCommand(argv, prCommentReply, deps, {
        usage:
          'pr-comment-reply [--input <items.json>]\n  Items (JSON array, stdin without --input): { "prUrl", "commentId", "body" }',
        examples: [
          'pr-comment-reply --input items.json',
          `echo '[{"prUrl":"https://dev.azure.com/contoso/Widgets/_git/widgets-api/pullrequest/1029","commentId":"thread-comment/12.1","body":"Fixed"}]' | pr-comment-reply`,
        ],
      }),
    process.argv.slice(2),
    defaultDeps(),
  );
};

if (require.main === module) {
  void main();
}
