// Creates work items from a JSON items file. See ../../../../SKILL.md.
import { runBatchCommand } from '../../app/batch';
import { workItemCreate } from '../../app/work-item-handlers';

import { defaultDeps, runCli } from './deps';

const main = async (): Promise<void> => {
  process.exitCode = await runCli(
    async (argv, deps) =>
      runBatchCommand(argv, workItemCreate, deps, {
        usage:
          'work-item-create [--input <items.json>]\n  Items (JSON array, stdin without --input): { "workItemUrl", "type", "title", "body", "areaPath"?, "iterationPath"? }',
        examples: [
          'work-item-create --input items.json',
          `echo '[{"workItemUrl":"https://dev.azure.com/contoso/Widgets/_workitems/edit/123","type":"Task","title":"Export orders","body":"Details"}]' | work-item-create`,
        ],
      }),
    process.argv.slice(2),
    defaultDeps(),
  );
};

if (require.main === module) {
  void main();
}
