import { usageError } from '../shared/errors';

import { formatReference, inTextNarrative, sortKey } from './apa';
import { parseArgs, printHelpIfRequested, requireString } from './args';
import { dataFile, loadCandidates, readJsonFile, requireRun } from './model';
import type { Deps } from './ports';
import type { ScoreReport } from './scoring';

const USAGE = 'references-format --run <node-dir> [--json]';

export type ReferenceLine = { id: string; cite: string; reference: string };

export const runReferencesFormat = (argv: readonly string[], deps: Deps): number => {
  if (
    printHelpIfRequested(
      argv,
      USAGE,
      deps.output,
      'references-format --run .tmp/perform-literature-review/my-topic/root',
      'references-format --run .tmp/perform-literature-review/my-topic/root --json',
    )
  ) {
    return 0;
  }
  const parsed = parseArgs(argv);
  const run = requireRun(deps.files, requireString(parsed, 'run', USAGE));
  const scoresFile = dataFile(run, 'scores');
  if (!deps.files.exists(scoresFile)) throw usageError('run the score command first');
  const included = new Set(
    (readJsonFile(deps.files, scoresFile, undefined) as ScoreReport).sources.map(
      (source) => source.id,
    ),
  );
  const lines: ReferenceLine[] = loadCandidates(deps.files, run)
    .filter((candidate) => included.has(candidate.id))
    .sort((left, right) => sortKey(left).localeCompare(sortKey(right)))
    .map((candidate) => ({
      id: candidate.id,
      cite: inTextNarrative(candidate),
      reference: formatReference(candidate),
    }));
  if (parsed['json'] === true) {
    deps.output.out(`${JSON.stringify(lines, null, 2)}\n`);
  } else {
    deps.output.out(
      lines
        .map((line) => `- ${line.reference} [${line.id}]`)
        .join('\n')
        .concat('\n'),
    );
  }
  return 0;
};
