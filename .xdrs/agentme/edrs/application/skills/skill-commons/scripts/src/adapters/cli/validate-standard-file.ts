// CLI: node validate-standard-file.ts <file>... [--kind findings|actions|published|action-hints]
// Exit 0 when every file is valid; exit 2 naming file, record key and attribute path otherwise.
import { promises as fs } from 'node:fs';

import { formatIssue, validateStandardFile } from '../../app/standard-validate';
import { printHelpIfRequested } from '../../shared/help';
import type { FileKind } from '../../shared/standard-types';
import { FILE_KINDS } from '../../shared/standard-vocabulary';

type Io = { out: (text: string) => void; err: (text: string) => void };

const USAGE =
  'validate-standard-file.ts <file>... [--kind findings|actions|published|action-hints]';

export const run = async (argv: readonly string[], io: Io): Promise<number> => {
  if (printHelpIfRequested(argv, USAGE, { out: io.out })) return 0;
  const kindAt = argv.indexOf('--kind');
  const kind = kindAt === -1 ? undefined : argv[kindAt + 1];
  if (kind !== undefined && !FILE_KINDS.includes(kind as FileKind)) {
    io.err(`--kind must be one of ${FILE_KINDS.join(', ')}\n`);
    return 1;
  }
  const files = argv.filter(
    (arg, index) => !arg.startsWith('--') && (kindAt === -1 || index !== kindAt + 1),
  );
  if (files.length === 0) {
    io.err(`usage: ${USAGE}\n`);
    return 1;
  }
  const results = await Promise.all(
    files.map(async (path) => {
      try {
        const text = await fs.readFile(path, 'utf8');
        const result = validateStandardFile(JSON.parse(text), path, kind as FileKind | undefined);
        return result.ok ? [] : result.issues.map((issue) => formatIssue(issue));
      } catch (error) {
        return (error as NodeJS.ErrnoException).code === undefined
          ? [`${path}: is not valid JSON`]
          : [`${path}: cannot be read`];
      }
    }),
  );
  const problems = results.flat();
  if (problems.length > 0) {
    io.err(`${problems.join('\n')}\n`);
    return 2;
  }
  io.out(`${files.length} file(s) valid\n`);
  return 0;
};

const main = async (): Promise<void> => {
  try {
    process.exitCode = await run(process.argv.slice(2), {
      out: (text) => process.stdout.write(text),
      err: (text) => process.stderr.write(text),
    });
  } catch (error) {
    process.stderr.write(`${(error as Error).message}\n`);
    process.exitCode = 1;
  }
};

if (require.main === module) {
  void main();
}
