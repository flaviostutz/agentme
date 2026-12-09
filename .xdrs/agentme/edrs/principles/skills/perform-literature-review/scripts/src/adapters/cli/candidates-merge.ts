// Entry point for candidates-merge. See ../../../../SKILL.md.
import { runCandidatesMerge } from '../../app/candidates';

import { defaultDeps, runCli } from './deps';

const main = async (): Promise<void> => {
  process.exitCode = await runCli(runCandidatesMerge, process.argv.slice(2), defaultDeps());
};

if (require.main === module) {
  void main();
}
