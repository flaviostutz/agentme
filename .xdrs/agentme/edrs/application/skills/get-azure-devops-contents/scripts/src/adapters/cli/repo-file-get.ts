// Downloads one file of an Azure DevOps repository into .tmp. See ../../../../SKILL.md.
import { runRepoFileGet } from '../../app/repo-file-get';

import { defaultDeps, runCli } from './deps';

const main = async (): Promise<void> => {
  process.exitCode = await runCli(runRepoFileGet, process.argv.slice(2), defaultDeps());
};

if (require.main === module) {
  void main();
}
