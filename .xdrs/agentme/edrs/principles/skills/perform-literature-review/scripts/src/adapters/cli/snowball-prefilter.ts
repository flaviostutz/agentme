// Entry point for snowball-prefilter. See ../../../../SKILL.md.
import { runSnowballPrefilter } from '../../app/prefilter';

import { defaultDeps, runCli } from './deps';

const main = async (): Promise<void> => {
  process.exitCode = await runCli(runSnowballPrefilter, process.argv.slice(2), defaultDeps());
};

if (require.main === module) {
  void main();
}
