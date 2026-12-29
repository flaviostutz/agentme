// Creates or updates work items from a JSON items file. See ../../../../SKILL.md.
import { runBatchCommand } from '../../app/batch';
import { workItemUpsert } from '../../app/work-item-handlers';

import { defaultDeps, runCli } from './deps';

const main = async (): Promise<void> => {
  process.exitCode = await runCli(
    async (argv, deps) =>
      runBatchCommand(argv, workItemUpsert, deps, {
        usage:
          'work-item-upsert [--input <items.json>]\n  Items (JSON array, stdin without --input): update = { "workItemUrl", "expectedRev", "title"?, "description"?, "tags"?, "areaPath"?, "iterationPath"?, "bodyField"? }; create (no expectedRev) = { "projectUrl", "type", "title", "description"?, "tags"?, "areaPath"?, "iterationPath"?, "bodyField"? }',
        examples: [
          'work-item-upsert --input items.json',
          `echo '[{"projectUrl":"https://dev.azure.com/contoso/Widgets","type":"Task","title":"Export orders","description":"Details","tags":["generated"]}]' | work-item-upsert`,
          `echo '[{"workItemUrl":"https://dev.azure.com/contoso/Widgets/_workitems/edit/123","expectedRev":4,"title":"New title"}]' | work-item-upsert`,
        ],
      }),
    process.argv.slice(2),
    defaultDeps(),
  );
};

if (require.main === module) {
  void main();
}
