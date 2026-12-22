// Writes published.json from the work-item-upsert results. See ../../../../SKILL.md.
import { RECORD_USAGE, runRecord } from '../../app/record';

import { defaultDeps, runCli } from './deps';

const main = async (): Promise<void> => {
  process.exitCode = await runCli(runRecord, RECORD_USAGE, process.argv.slice(2), defaultDeps());
};

if (require.main === module) {
  void main();
}
