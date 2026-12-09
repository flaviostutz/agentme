// Entry point for child-import. See ../../../../SKILL.md.
import { runChildImport } from '../../app/child-import';

import { defaultDeps, runCli } from './deps';

const main = async (): Promise<void> => {
  process.exitCode = await runCli(runChildImport, process.argv.slice(2), defaultDeps());
};

if (require.main === module) {
  void main();
}
