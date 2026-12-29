// Fits the pending findings to the detailed actions of a previous plan and carries them. See ../../../../SKILL.md.
import { runMatch } from '../../app/match';

import { defaultDeps, runCli } from './deps';

const USAGE =
  'match.ts --out-dir <run-dir> [--previous <run-dir | actions.json>] [--new <producer:key,...>] [--redo <action-key,...>]';

const main = async (): Promise<void> => {
  process.exitCode = await runCli(runMatch, process.argv.slice(2), defaultDeps(), USAGE);
};

if (require.main === module) {
  void main();
}
