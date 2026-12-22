// Adds work item comments from a JSON items file. See ../../../../SKILL.md.
import { runBatchCommand } from '../../app/batch';
import { workItemCommentCreate } from '../../app/work-item-handlers';

import { defaultDeps, runCli } from './deps';

const main = async (): Promise<void> => {
  process.exitCode = await runCli(
    async (argv, deps) =>
      runBatchCommand(argv, workItemCommentCreate, deps, {
        usage:
          'work-item-comment-create [--input <items.json>]\n  Items (JSON array, stdin without --input): { "workItemUrl", "body" }',
        examples: [
          'work-item-comment-create --input items.json',
          `echo '[{"workItemUrl":"https://dev.azure.com/contoso/Widgets/_workitems/edit/123","body":"Done"}]' | work-item-comment-create`,
        ],
      }),
    process.argv.slice(2),
    defaultDeps(),
  );
};

if (require.main === module) {
  void main();
}
