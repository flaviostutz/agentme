// Entry point for review-ratio-check. See ../../../../SKILL.md.
import { runReviewRatioCheck } from '../../app/ratio';

import { defaultDeps, runCli } from './deps';

const main = async (): Promise<void> => {
  process.exitCode = await runCli(runReviewRatioCheck, process.argv.slice(2), defaultDeps());
};

if (require.main === module) {
  void main();
}
