// Updates issue title and body from a JSON items file. See ../../../../SKILL.md.
import { runBatchCommand } from '../../app/batch';
import { issueUpdate } from '../../app/issue-handlers';

import { defaultDeps, runCli } from './deps';

const main = async (): Promise<void> => {
  process.exitCode = await runCli(
    async (argv, deps) =>
      runBatchCommand(argv, issueUpdate, deps, {
        usage:
          'issue-update [--input <items.json>]\n  Items (JSON array, stdin without --input): { "issueUrl", "expectedUpdatedAt", "title"?, "body"? }',
        examples: [
          'issue-update --input items.json',
          `echo '[{"issueUrl":"https://github.com/acme/widgets/issues/42","expectedUpdatedAt":"2026-05-01T10:00:00Z","title":"New title"}]' | issue-update`,
        ],
      }),
    process.argv.slice(2),
    defaultDeps(),
  );
};

if (require.main === module) {
  void main();
}
