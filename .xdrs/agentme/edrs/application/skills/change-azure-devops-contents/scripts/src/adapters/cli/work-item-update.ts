// Updates work item title and body from a JSON items file. See ../../../../SKILL.md.
import { runBatchCommand } from '../../app/batch';
import { workItemUpdate } from '../../app/work-item-handlers';

import { defaultDeps, runCli } from './deps';

const main = async (): Promise<void> => {
  process.exitCode = await runCli(
    async (argv, deps) =>
      runBatchCommand(argv, workItemUpdate, deps, {
        usage:
          'work-item-update [--input <items.json>]\n  Items (JSON array, stdin without --input): { "workItemUrl", "expectedRev", "title"?, "body"?, "bodyField"? }',
        examples: [
          'work-item-update --input items.json',
          `echo '[{"workItemUrl":"https://dev.azure.com/contoso/Widgets/_workitems/edit/123","expectedRev":4,"title":"New title"}]' | work-item-update`,
        ],
      }),
    process.argv.slice(2),
    defaultDeps(),
  );
};

if (require.main === module) {
  void main();
}
