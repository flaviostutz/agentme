// Prints mechanical policy findings of a skill folder as JSON. See ../../../../SKILL.md.
import { runLintSkill } from '../../app/lint-skill-cmd';

import { defaultDeps, runCli } from './deps';

const main = async (): Promise<void> => {
  process.exitCode = await runCli(runLintSkill, process.argv.slice(2), defaultDeps());
};

if (require.main === module) {
  void main();
}
