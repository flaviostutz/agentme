// Entry point for fulltext-convert. See ../../../../SKILL.md.
import { runFulltextConvert } from '../../app/fulltext';

import { defaultDeps, runCli } from './deps';

const main = async (): Promise<void> => {
  process.exitCode = await runCli(runFulltextConvert, process.argv.slice(2), defaultDeps());
};

if (require.main === module) {
  void main();
}
