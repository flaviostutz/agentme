// Prints one Azure DevOps pipeline definition as JSON. See ../../../../SKILL.md.
import { runPipelineGet } from '../../app/pipeline-get';

import { defaultDeps, runCli } from './deps';

const main = async (): Promise<void> => {
  process.exitCode = await runCli(runPipelineGet, process.argv.slice(2), defaultDeps());
};

if (require.main === module) {
  void main();
}
