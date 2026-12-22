// Classifies every action of an actions.json and writes the dry-run and the batch files. See ../../../../SKILL.md.
import { PLAN_USAGE, runPlan } from '../../app/plan-command';

import { defaultDeps, runCli } from './deps';

const main = async (): Promise<void> => {
  process.exitCode = await runCli(runPlan, PLAN_USAGE, process.argv.slice(2), defaultDeps());
};

if (require.main === module) {
  void main();
}
