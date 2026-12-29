import { parseArgs, printHelpIfRequested, requireString } from './args';
import { loadMergeLog } from './candidates';
import {
  type Candidate,
  dataFile,
  latestScreening,
  loadCandidates,
  loadScreening,
  requireRun,
  type ScreeningEntry,
  writeJsonFile,
} from './model';
import type { Deps } from './ports';

const USAGE = 'prisma-count --run <node-dir>';

export type Prisma = {
  identified: Record<string, number>;
  identifiedTotal: number;
  duplicatesRemoved: number;
  screened: number;
  notYetScreened: number;
  excludedTitleAbstract: Record<string, number>;
  fullTextAssessed: number;
  excludedFullText: Record<string, number>;
  removedByRule: Record<string, number>;
  included: { total: number; scholarly: number; grey: number };
};

const bump = (record: Record<string, number>, key: string): void => {
  record[key] = (record[key] ?? 0) + 1;
};

const countExclusions = (
  latest: ReadonlyMap<string, ScreeningEntry>,
  fullText: boolean,
): Record<string, number> => {
  const counts: Record<string, number> = {};
  for (const entry of latest.values()) {
    if (entry.decision === 'exclude' && (entry.stage === 'fulltext') === fullText)
      bump(counts, entry.reason ?? 'other');
  }
  return counts;
};

export const prismaCounts = (
  candidates: readonly Candidate[],
  screening: readonly ScreeningEntry[],
  log: readonly { origin: string; detail: string | null; received: number; duplicates: number }[],
): Prisma => {
  const identified: Record<string, number> = {};
  let duplicatesRemoved = 0;
  for (const entry of log) {
    const key = entry.origin === 'child' ? `child:${entry.detail ?? ''}` : entry.origin;
    identified[key] = (identified[key] ?? 0) + entry.received;
    duplicatesRemoved += entry.duplicates;
  }
  const latest = latestScreening(screening);
  const removedByRule: Record<string, number> = {};
  const included = { total: 0, scholarly: 0, grey: 0 };
  for (const candidate of candidates) {
    if (latest.get(candidate.id)?.decision !== 'include') continue;
    if (candidate.isRetracted) bump(removedByRule, 'retracted');
    else if (candidate.venue?.isSuspectedHijacked === true)
      bump(removedByRule, 'suspected-hijacked-venue');
    else {
      included.total += 1;
      included[candidate.kind] += 1;
    }
  }
  const screened = candidates.filter((candidate) => latest.has(candidate.id)).length;
  return {
    identified,
    identifiedTotal: Object.values(identified).reduce((sum, value) => sum + value, 0),
    duplicatesRemoved,
    screened,
    notYetScreened: candidates.length - screened,
    excludedTitleAbstract: countExclusions(latest, false),
    fullTextAssessed: [...latest.values()].filter((entry) => entry.stage === 'fulltext').length,
    excludedFullText: countExclusions(latest, true),
    removedByRule,
    included,
  };
};

const listing = (record: Record<string, number>): string => {
  const entries = Object.entries(record);
  return entries.length === 0 ? '0' : entries.map(([key, value]) => `${key} ${value}`).join(', ');
};

const sum = (record: Record<string, number>): number =>
  Object.values(record).reduce((total, value) => total + value, 0);

export const prismaTable = (prisma: Prisma): string =>
  [
    '| Stage | Count | Detail |',
    '|---|---|---|',
    `| Identified | ${prisma.identifiedTotal} | ${listing(prisma.identified)} |`,
    `| Duplicates removed | ${prisma.duplicatesRemoved} | |`,
    `| Screened (title/abstract) | ${prisma.screened} | not yet screened ${prisma.notYetScreened} |`,
    `| Excluded at title/abstract | ${sum(prisma.excludedTitleAbstract)} | ${listing(prisma.excludedTitleAbstract)} |`,
    `| Full text assessed | ${prisma.fullTextAssessed} | |`,
    `| Excluded at full text | ${sum(prisma.excludedFullText)} | ${listing(prisma.excludedFullText)} |`,
    `| Removed by rule | ${sum(prisma.removedByRule)} | ${listing(prisma.removedByRule)} |`,
    `| Included | ${prisma.included.total} | scholarly ${prisma.included.scholarly}, grey ${prisma.included.grey} |`,
    '',
  ].join('\n');

export const runPrismaCount = (argv: readonly string[], deps: Deps): number => {
  if (
    printHelpIfRequested(
      argv,
      USAGE,
      deps.output,
      'prisma-count --run .tmp/perform-literature-review/my-topic/root',
    )
  ) {
    return 0;
  }
  const run = requireRun(deps.files, requireString(parseArgs(argv), 'run', USAGE));
  const prisma = prismaCounts(
    loadCandidates(deps.files, run),
    loadScreening(deps.files, run),
    loadMergeLog(deps, run),
  );
  writeJsonFile(deps.files, dataFile(run, 'prisma'), prisma);
  deps.output.out(prismaTable(prisma));
  return 0;
};
