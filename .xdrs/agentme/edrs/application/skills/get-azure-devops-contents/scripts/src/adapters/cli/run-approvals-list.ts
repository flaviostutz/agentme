// Lists the approvals and checks of one Azure DevOps pipeline run as JSON. See ../../../../SKILL.md.
import { runRunApprovalsList } from '../../app/run-approvals-list';

import { defaultDeps, runCli } from './deps';

const main = async (): Promise<void> => {
  process.exitCode = await runCli(runRunApprovalsList, process.argv.slice(2), defaultDeps());
};

if (require.main === module) {
  void main();
}
