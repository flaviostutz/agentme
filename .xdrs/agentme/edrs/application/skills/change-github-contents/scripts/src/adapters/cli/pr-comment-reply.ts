// Replies to PR comments from a JSON items file. See ../../../../SKILL.md.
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
          `echo '[{"prUrl":"https://github.com/acme/widgets/pull/7","commentId":"review-comment/10","body":"Fixed"}]' | pr-comment-reply`,
        ],
      }),
    process.argv.slice(2),
    defaultDeps(),
  );
};

if (require.main === module) {
  void main();
}
