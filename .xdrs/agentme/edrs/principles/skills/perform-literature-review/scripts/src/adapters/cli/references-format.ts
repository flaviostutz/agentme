// Entry point for references-format. See ../../../../SKILL.md.
import { runReferencesFormat } from '../../app/references';

import { defaultDeps, runCli } from './deps';

const main = async (): Promise<void> => {
  process.exitCode = await runCli(runReferencesFormat, process.argv.slice(2), defaultDeps());
};

if (require.main === module) {
  void main();
}
