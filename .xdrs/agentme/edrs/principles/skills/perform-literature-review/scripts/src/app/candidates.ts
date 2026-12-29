import { createHash } from 'node:crypto';

import { usageError } from '../shared/errors';

import { parseArgs, printHelpIfRequested, requireString } from './args';
import {
  type Candidate,
  dataFile,
  GREY_TIERS,
  loadCandidates,
  type Origin,
  ORIGINS,
  readJsonFile,
  requireRun,
  writeJsonFile,
} from './model';
import type { Deps } from './ports';
import { asArray, asEnum, asObject, asString, type Obj, optNumber, optString } from './validate';

const USAGE =
  'candidates-merge --run <node-dir> --input <json-file> --origin seed|search|backward|forward|grey [--detail <text>] [--round <n>]';

type Draft = Omit<Candidate, 'id'>;

const obj = (value: unknown): Obj =>
  value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as Obj) : {};
const str = (value: unknown): string | null =>
  typeof value === 'string' && value.trim() !== '' ? value.trim() : null;
const num = (value: unknown): number | null =>
  typeof value === 'number' && Number.isFinite(value) ? value : null;

export const bareDoi = (value: unknown): string | null => {
  const text = str(value);
  return text === null ? null : text.replace(/^https?:\/\/(?:dx\.)?doi\.org\//iu, '').toLowerCase();
};

export const shortOpenalexId = (value: unknown): string | null => {
  const text = str(value);
  return text === null ? null : text.replace(/^https:\/\/openalex\.org\//u, '');
};

export const normalizeUrl = (value: string): string => {
  const url = new URL(value);
  for (const name of url.searchParams.keys()) {
    if (name.startsWith('utm_')) url.searchParams.delete(name);
  }
  const host = url.hostname.replace(/^www\./u, '');
  const pathname = url.pathname.replace(/\/+$/u, '');
  const query = url.searchParams.toString();
  return `${host}${pathname}${query === '' ? '' : `?${query}`}`.toLowerCase();
};

export const normalizeTitle = (title: string): string =>
  title
    .normalize('NFKD')
    .replaceAll(/[̀-ͯ]/gu, '')
    .toLowerCase()
    .replaceAll(/[^a-z0-9]+/gu, ' ')
    .trim();

const venueOf = (work: Obj): Candidate['venue'] => {
  const source = obj(obj(work['primary_location'])['source']);
  if (Object.keys(source).length === 0) return null;
  const listed = Array.isArray(source['listed_in']) && source['listed_in'].length > 0;
  return {
    name: str(source['display_name']),
    isCore: source['is_core'] === true,
    isInDoaj: source['is_in_doaj'] === true,
    isSuspectedHijacked: source['is_suspected_hijacked'] === true,
    listed,
  };
};

const biblioOf = (work: Obj): Candidate['biblio'] => {
  const biblio = obj(work['biblio']);
  if (Object.keys(biblio).length === 0) return null;
  return {
    volume: str(biblio['volume']),
    issue: str(biblio['issue']),
    firstPage: str(biblio['first_page']),
    lastPage: str(biblio['last_page']),
  };
};

const authorsOf = (work: Obj): string[] =>
  (Array.isArray(work['authorships']) ? work['authorships'] : [])
    .map((authorship) => str(obj(obj(authorship)['author'])['display_name']))
    .filter((name): name is string => name !== null);

// Open-access copies in try order: best PDF, other PDFs, then landing pages; https only.
export const oaUrlsOf = (work: Obj): string[] => {
  const best = obj(work['best_oa_location']);
  const others = (Array.isArray(work['locations']) ? work['locations'] : [])
    .map((location) => obj(location))
    .filter((location) => location['is_oa'] === true);
  const ordered = [
    str(best['pdf_url']),
    ...others.map((location) => str(location['pdf_url'])),
    str(best['landing_page_url']),
    ...others.map((location) => str(location['landing_page_url'])),
  ];
  return [...new Set(ordered.filter((url): url is string => url?.startsWith('https://') === true))];
};

export const fromOpenalex = (
  work: Obj,
  origin: Origin,
  detail: string | null,
  round: number,
): Draft => ({
  kind: 'scholarly',
  origin,
  originDetail: detail,
  round,
  openalexId: shortOpenalexId(work['id']),
  doi: bareDoi(work['doi']),
  url: str(work['doi']) ?? str(work['id']),
  title: str(work['title']) ?? str(work['display_name']) ?? '(untitled)',
  year: num(work['publication_year']),
  authors: authorsOf(work),
  venue: venueOf(work),
  publisher: null,
  workType: str(work['type']),
  greyTier: null,
  citedByCount: num(work['cited_by_count']),
  percentile: num(obj(work['citation_normalized_percentile'])['value']),
  fwci: num(work['fwci']),
  isRetracted: work['is_retracted'] === true,
  biblio: biblioOf(work),
  oaPdfUrl: str(obj(work['best_oa_location'])['pdf_url']),
  oaUrls: oaUrlsOf(work),
  abstract: str(work['abstract']),
  referencedWorks: (Array.isArray(work['referenced_works']) ? work['referenced_works'] : [])
    .map((id) => shortOpenalexId(id))
    .filter((id): id is string => id !== null),
});

export const fromGrey = (item: unknown, index: number, round: number): Draft => {
  const where = `grey input[${index}]`;
  const entry = asObject(item, where);
  const url = asString(entry['url'], `${where}.url`);
  if (!url.startsWith('https://')) throw usageError(`${where}.url must be an https URL`);
  const authors =
    entry['authors'] === undefined ? [] : asArray(entry['authors'], `${where}.authors`);
  return {
    kind: 'grey',
    origin: 'grey',
    originDetail: null,
    round,
    openalexId: null,
    doi: null,
    url,
    title: asString(entry['title'], `${where}.title`),
    year: optNumber(entry['year'], `${where}.year`) ?? null,
    authors: authors.map((author, position) => asString(author, `${where}.authors[${position}]`)),
    venue: null,
    publisher: optString(entry['publisher'], `${where}.publisher`) ?? null,
    workType: optString(entry['type'], `${where}.type`) ?? 'report',
    greyTier: asEnum(entry['tier'], GREY_TIERS, `${where}.tier`),
    citedByCount: null,
    percentile: null,
    fwci: null,
    isRetracted: false,
    biblio: null,
    oaPdfUrl: null,
    oaUrls: [url],
    abstract: optString(entry['summary'], `${where}.summary`) ?? null,
    referencedWorks: [],
  };
};

export const dedupeKeys = (candidate: Draft): string[] => {
  const keys: string[] = [];
  if (candidate.doi !== null) keys.push(`doi:${candidate.doi}`);
  if (candidate.openalexId !== null) keys.push(`oa:${candidate.openalexId}`);
  if (candidate.kind === 'grey' && candidate.url !== null)
    keys.push(`url:${normalizeUrl(candidate.url)}`);
  keys.push(`title:${normalizeTitle(candidate.title)}:${candidate.year ?? ''}`);
  return keys;
};

// Accepts works-list output ({results}), work-get output ({work}) or a bare array.
export const inputItems = (value: unknown): unknown[] => {
  if (Array.isArray(value)) return value;
  const record = obj(value);
  if (Array.isArray(record['results'])) return record['results'];
  if (record['work'] !== undefined && record['work'] !== null) return [record['work']];
  throw usageError('input must be an array, a works-list output or a work-get output');
};

const nextId = (candidates: readonly Candidate[]): number =>
  candidates.reduce((max, candidate) => Math.max(max, Number(candidate.id.slice(1))), 0) + 1;

export type MergeResult = { received: number; added: number; duplicates: number; total: number };

export const mergeDrafts = (existing: Candidate[], drafts: readonly Draft[]): MergeResult => {
  const known = new Set(existing.flatMap((candidate) => dedupeKeys(candidate)));
  let next = nextId(existing);
  let added = 0;
  for (const draft of drafts) {
    const keys = dedupeKeys(draft);
    if (keys.some((key) => known.has(key))) continue;
    for (const key of keys) known.add(key);
    existing.push({ id: `S${next}`, ...draft });
    next += 1;
    added += 1;
  }
  return {
    received: drafts.length,
    added,
    duplicates: drafts.length - added,
    total: existing.length,
  };
};

type LogEntry = MergeResult & {
  signature: string;
  origin: Origin;
  detail: string | null;
  round: number;
};

// Re-running the same merge replaces its log entry, so PRISMA counts stay idempotent.
export const recordMerge = (log: LogEntry[], entry: LogEntry): LogEntry[] => {
  const previous = log.find((item) => item.signature === entry.signature);
  if (previous === undefined) return [...log, entry];
  return log.map((item) =>
    item.signature === entry.signature
      ? { ...entry, added: item.added, duplicates: entry.received - item.added }
      : item,
  );
};

export const signatureOf = (
  origin: Origin,
  detail: string | null,
  round: number,
  drafts: readonly Draft[],
): string =>
  createHash('sha256')
    .update(
      JSON.stringify([origin, detail, round, drafts.map((draft) => dedupeKeys(draft)[0]).sort()]),
    )
    .digest('hex')
    .slice(0, 16);

export const loadMergeLog = (deps: Deps, run: string): LogEntry[] =>
  asArray(readJsonFile(deps.files, dataFile(run, 'merge-log'), []), 'merge-log.json') as LogEntry[];

export const mergeIntoRun = (
  deps: Deps,
  run: string,
  origin: Origin,
  detail: string | null,
  round: number,
  drafts: Draft[],
): MergeResult => {
  const candidates = loadCandidates(deps.files, run);
  const result = mergeDrafts(candidates, drafts);
  const log = recordMerge(loadMergeLog(deps, run), {
    ...result,
    signature: signatureOf(origin, detail, round, drafts),
    origin,
    detail,
    round,
  });
  writeJsonFile(deps.files, dataFile(run, 'candidates'), candidates);
  writeJsonFile(deps.files, dataFile(run, 'merge-log'), log);
  return result;
};

export const runCandidatesMerge = (argv: readonly string[], deps: Deps): number => {
  if (
    printHelpIfRequested(
      argv,
      USAGE,
      deps.output,
      'candidates-merge --run .tmp/perform-literature-review/my-topic/root --input seeds.json --origin seed',
      'candidates-merge --run .tmp/perform-literature-review/my-topic/root --input backward.json --origin backward --round 1',
    )
  ) {
    return 0;
  }
  const parsed = parseArgs(argv);
  const run = requireRun(deps.files, requireString(parsed, 'run', USAGE));
  const origin = asEnum(requireString(parsed, 'origin', USAGE), ORIGINS, '--origin');
  if (origin === 'child') throw usageError('use child-import for child reviews');
  const detail = typeof parsed['detail'] === 'string' ? parsed['detail'] : null;
  const round = Number(typeof parsed['round'] === 'string' ? parsed['round'] : '0');
  if (!Number.isInteger(round) || round < 0 || round > 5)
    throw usageError('--round must be 0 to 5');
  const inputFile = requireString(parsed, 'input', USAGE);
  const items = inputItems(readJsonFile(deps.files, inputFile, undefined));
  const drafts =
    origin === 'grey'
      ? items.map((item, index) => fromGrey(item, index, round))
      : items.map((item) => fromOpenalex(obj(item), origin, detail, round));
  const result = mergeIntoRun(deps, run, origin, detail, round, drafts);
  deps.output.out(`${JSON.stringify({ status: 'ok', ...result })}\n`);
  return 0;
};
