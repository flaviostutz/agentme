// Prints the budget-get result as JSON. See ../../../../SKILL.md.
import { runBudgetGet } from '../../app/commands';

import { defaultDeps, runCli } from './deps';

const main = async (): Promise<void> => {
  process.exitCode = await runCli(runBudgetGet, process.argv.slice(2), defaultDeps());
};

if (require.main === module) {
  void main();
}
