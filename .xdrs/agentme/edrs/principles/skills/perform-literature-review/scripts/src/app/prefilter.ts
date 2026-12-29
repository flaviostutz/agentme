import { usageError } from '../shared/errors';

import { parseArgs, printHelpIfRequested, requireString } from './args';
import { dedupeKeys, fromOpenalex, inputItems, normalizeTitle } from './candidates';
import { loadCandidates, readJsonFile, requireRun, writeJsonFile } from './model';
import type { Deps } from './ports';
import type { Obj } from './validate';

const USAGE =
  'snowball-prefilter --run <node-dir> --input <works-list-json> --keywords "<k1>,<k2>" --out <json-file> [--max <1-50>]';

export const parseKeywords = (text: string): string[] => {
  const keywords = text
    .split(',')
    .map((keyword) => normalizeTitle(keyword))
    .filter((keyword) => keyword.length > 0);
  if (keywords.length === 0) throw usageError('--keywords needs at least one keyword');
  return [...new Set(keywords)];
};

export const matchCount = (text: string, keywords: readonly string[]): number => {
  const haystack = ` ${normalizeTitle(text)} `;
  return keywords.filter((keyword) => haystack.includes(` ${keyword} `)).length;
};

export type Ranked = { work: Obj; matches: number };

// Keeps works not yet known to the run that match at least one keyword, best matches first.
export const prefilter = (
  works: readonly Obj[],
  keywords: readonly string[],
  known: ReadonlySet<string>,
  max: number,
): Ranked[] =>
  works
    .filter(
      (work) => !dedupeKeys(fromOpenalex(work, 'backward', null, 0)).some((key) => known.has(key)),
    )
    .map((work) => {
      const text = `${String(work['title'] ?? '')} ${String(work['abstract'] ?? '')}`;
      return { work, matches: matchCount(text, keywords) };
    })
    .filter((ranked) => ranked.matches > 0)
    .sort((left, right) => right.matches - left.matches)
    .slice(0, max);

export const runSnowballPrefilter = (argv: readonly string[], deps: Deps): number => {
  if (
    printHelpIfRequested(
      argv,
      USAGE,
      deps.output,
      'snowball-prefilter --run .tmp/perform-literature-review/my-topic/root --input works.json --keywords "caching,latency" --out filtered.json --max 15',
    )
  ) {
    return 0;
  }
  const parsed = parseArgs(argv);
  const run = requireRun(deps.files, requireString(parsed, 'run', USAGE));
  const keywords = parseKeywords(requireString(parsed, 'keywords', USAGE));
  const max = Number(typeof parsed['max'] === 'string' ? parsed['max'] : '15');
  if (!Number.isInteger(max) || max < 1 || max > 50) throw usageError('--max must be 1 to 50');
  const works = inputItems(
    readJsonFile(deps.files, requireString(parsed, 'input', USAGE), []),
  ) as Obj[];
  const known = new Set(
    loadCandidates(deps.files, run).flatMap((candidate) => dedupeKeys(candidate)),
  );
  const kept = prefilter(works, keywords, known, max);
  writeJsonFile(deps.files, requireString(parsed, 'out', USAGE), {
    results: kept.map((ranked) => ranked.work),
  });
  deps.output.out(
    `${JSON.stringify({ status: 'ok', received: works.length, kept: kept.length, keywords })}\n`,
  );
  return 0;
};
