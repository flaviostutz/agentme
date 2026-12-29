// Resolves PR review threads from a JSON items file. See ../../../../SKILL.md.
import { runBatchCommand } from '../../app/batch';
import { prThreadResolve } from '../../app/pr-handlers';

import { defaultDeps, runCli } from './deps';

const main = async (): Promise<void> => {
  process.exitCode = await runCli(
    async (argv, deps) =>
      runBatchCommand(argv, prThreadResolve, deps, {
        usage:
          'pr-thread-resolve [--input <items.json>]\n  Items (JSON array, stdin without --input): { "prUrl", "commentId" }',
        examples: [
          'pr-thread-resolve --input items.json',
          `echo '[{"prUrl":"https://github.com/acme/widgets/pull/7","commentId":"review-comment/10"}]' | pr-thread-resolve`,
        ],
      }),
    process.argv.slice(2),
    defaultDeps(),
  );
};

if (require.main === module) {
  void main();
}
