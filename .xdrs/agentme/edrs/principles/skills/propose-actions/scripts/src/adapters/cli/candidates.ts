// Reads and validates findings files and prepares the candidate groups. See ../../../../SKILL.md.
import { runCandidates } from '../../app/candidates';

import { defaultDeps, runCli } from './deps';

const USAGE =
  'candidates.ts --findings <findings.json|folder> [--findings ...] [--config <file>] [--assume <producer>:severity=<v>,status=<v>,target_date=<date|none>] [--assume-defaults] [--run-name <name>] [--out-dir <dir>] [--today <YYYY-MM-DD>] [--detail <n>]';

const main = async (): Promise<void> => {
  process.exitCode = await runCli(runCandidates, process.argv.slice(2), defaultDeps(), USAGE);
};

if (require.main === module) {
  void main();
}
