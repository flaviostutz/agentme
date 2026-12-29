// Lists work items created or changed in the last N days of an Azure DevOps project as JSON. See ../../../../SKILL.md.
import { runWorkItemsList } from '../../app/work-items-list';

import { defaultDeps, runCli } from './deps';

const main = async (): Promise<void> => {
  process.exitCode = await runCli(runWorkItemsList, process.argv.slice(2), defaultDeps());
};

if (require.main === module) {
  void main();
}
