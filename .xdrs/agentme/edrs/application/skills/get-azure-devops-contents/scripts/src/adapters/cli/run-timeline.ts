// Prints the stages, jobs, tasks and log ids of one Azure DevOps pipeline run as JSON. See ../../../../SKILL.md.
import { runRunTimeline } from '../../app/run-timeline';

import { defaultDeps, runCli } from './deps';

const main = async (): Promise<void> => {
  process.exitCode = await runCli(runRunTimeline, process.argv.slice(2), defaultDeps());
};

if (require.main === module) {
  void main();
}
