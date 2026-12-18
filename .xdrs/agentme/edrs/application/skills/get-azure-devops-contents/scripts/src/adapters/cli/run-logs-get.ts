// Downloads chosen logs of one Azure DevOps pipeline run into .tmp. See ../../../../SKILL.md.
import { runRunLogsGet } from '../../app/run-logs-get';

import { defaultDeps, runCli } from './deps';

const main = async (): Promise<void> => {
  process.exitCode = await runCli(runRunLogsGet, process.argv.slice(2), defaultDeps());
};

if (require.main === module) {
  void main();
}
