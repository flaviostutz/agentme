// Posts issue comments from a JSON items file. See ../../../../SKILL.md.
import { runBatchCommand } from '../../app/batch';
import { issueCommentCreate } from '../../app/issue-handlers';

import { defaultDeps, runCli } from './deps';

const main = async (): Promise<void> => {
  process.exitCode = await runCli(
    async (argv, deps) =>
      runBatchCommand(argv, issueCommentCreate, deps, {
        usage:
          'issue-comment-create [--input <items.json>]\n  Items (JSON array, stdin without --input): { "issueUrl", "body" }',
        examples: [
          'issue-comment-create --input items.json',
          `echo '[{"issueUrl":"https://github.com/acme/widgets/issues/42","body":"Thanks"}]' | issue-comment-create`,
        ],
      }),
    process.argv.slice(2),
    defaultDeps(),
  );
};

if (require.main === module) {
  void main();
}
