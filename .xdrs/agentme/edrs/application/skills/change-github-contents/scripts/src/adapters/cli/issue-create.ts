// Creates issues from a JSON items file. See ../../../../SKILL.md.
import { runBatchCommand } from '../../app/batch';
import { issueCreate } from '../../app/issue-handlers';

import { defaultDeps, runCli } from './deps';

const main = async (): Promise<void> => {
  process.exitCode = await runCli(
    async (argv, deps) =>
      runBatchCommand(argv, issueCreate, deps, {
        usage:
          'issue-create [--input <items.json>]\n  Items (JSON array, stdin without --input): { "repoUrl", "title", "body" }',
        examples: [
          'issue-create --input items.json',
          `echo '[{"repoUrl":"https://github.com/acme/widgets","title":"Export orders","body":"Details"}]' | issue-create`,
        ],
      }),
    process.argv.slice(2),
    defaultDeps(),
  );
};

if (require.main === module) {
  void main();
}
