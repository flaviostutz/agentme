// Lists Git tags of an Azure DevOps repository, optionally those pointing at one commit. See ../../../../SKILL.md.
import { runTagsList } from '../../app/tags-list';

import { defaultDeps, runCli } from './deps';

const main = async (): Promise<void> => {
  process.exitCode = await runCli(runTagsList, process.argv.slice(2), defaultDeps());
};

if (require.main === module) {
  void main();
}
