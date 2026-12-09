// Entry point for prisma-count. See ../../../../SKILL.md.
import { runPrismaCount } from '../../app/prisma';

import { defaultDeps, runCli } from './deps';

const main = async (): Promise<void> => {
  process.exitCode = await runCli(runPrismaCount, process.argv.slice(2), defaultDeps());
};

if (require.main === module) {
  void main();
}
