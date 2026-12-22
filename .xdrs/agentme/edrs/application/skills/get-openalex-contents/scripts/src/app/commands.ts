import { usageError } from '../shared/errors';
import { printHelpIfRequested } from '../shared/skill-commons';

import { parseArgs, type ParsedArgs } from './args';
import {
  assertSafeQuery,
  callApi,
  exitCodeFor,
  MAX_FILTER_LENGTH,
  normalizeWork,
  type ApiResult,
} from './openalex';
import type { Deps } from './ports';

const WORKS_LIST_USAGE =
  'works-list (--search <text> | --filter <filter>) [--sort <field:asc|desc>] [--per-page <1-200>] [--cursor <cursor> | --page <n>] [--select <fields>]';
const WORK_GET_USAGE = 'work-get (--id <W123> | --doi <10.x/y>) [--select <fields>]';

// A stable, well-known work: single-work GETs cost $0 and still return the budget headers.
export const BUDGET_PROBE_WORK = 'W2741809807';

const optionalString = (parsed: ParsedArgs, name: string, usage: string): string | undefined => {
  const value = parsed[name];
  if (value === undefined) return undefined;
  if (typeof value !== 'string') throw usageError(`--${name} needs a value. Usage: ${usage}`);
  return value;
};

const rejectUnknown = (parsed: ParsedArgs, allowed: readonly string[], usage: string): void => {
  for (const name of Object.keys(parsed)) {
    if (!allowed.includes(name)) throw usageError(`unknown flag --${name}. Usage: ${usage}`);
  }
};

const SELECT = /^[a-z_]+(?:,[a-z_]+)*$/u;
const SORT = /^[a-z_.]+(?::(?:asc|desc))?$/u;
const FILTER_CHARS = /^[\w.:|,<>!\-/ ]+$/u;

const checkSelect = (value: string | undefined): string | undefined => {
  if (value !== undefined && !SELECT.test(value)) {
    throw usageError(
      '--select must be a comma list of field names such as id,title,cited_by_count',
    );
  }
  return value;
};

const checkInteger = (
  value: string | undefined,
  name: string,
  min: number,
  max: number,
): string | undefined => {
  if (value === undefined) return undefined;
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < min || parsed > max) {
    throw usageError(`--${name} must be an integer from ${min} to ${max}`);
  }
  return String(parsed);
};

const print = (deps: Deps, payload: Record<string, unknown>): void => {
  deps.output.out(`${JSON.stringify(payload, null, 2)}\n`);
};

const base = (result: ApiResult): Record<string, unknown> => ({
  status: result.status,
  ...(result.message === undefined ? {} : { message: result.message }),
  budget: result.budget,
});

type WorksListParams = Record<string, string | undefined>;

const worksListParams = (parsed: ParsedArgs): WorksListParams => {
  const searchText = optionalString(parsed, 'search', WORKS_LIST_USAGE);
  const filter = optionalString(parsed, 'filter', WORKS_LIST_USAGE);
  if (searchText === undefined && filter === undefined) {
    throw usageError(`--search or --filter is required. Usage: ${WORKS_LIST_USAGE}`);
  }
  if (filter !== undefined && !FILTER_CHARS.test(filter)) {
    throw usageError('--filter has unsupported characters');
  }
  const sort = optionalString(parsed, 'sort', WORKS_LIST_USAGE);
  if (sort !== undefined && !SORT.test(sort)) throw usageError('--sort must look like field:desc');
  const cursor = optionalString(parsed, 'cursor', WORKS_LIST_USAGE);
  const page = checkInteger(optionalString(parsed, 'page', WORKS_LIST_USAGE), 'page', 1, 10_000);
  if (cursor !== undefined && page !== undefined) {
    throw usageError('use --cursor or --page, not both');
  }
  return {
    search: searchText === undefined ? undefined : assertSafeQuery(searchText, 'search'),
    filter: filter === undefined ? undefined : assertSafeQuery(filter, 'filter', MAX_FILTER_LENGTH),
    sort,
    per_page:
      checkInteger(optionalString(parsed, 'per-page', WORKS_LIST_USAGE), 'per-page', 1, 200) ??
      '25',
    cursor,
    page,
    select: checkSelect(optionalString(parsed, 'select', WORKS_LIST_USAGE)),
  };
};

export const runWorksList = async (argv: readonly string[], deps: Deps): Promise<number> => {
  if (
    printHelpIfRequested(
      argv,
      WORKS_LIST_USAGE,
      deps.output,
      'works-list --search "graph neural networks" --per-page 10',
      'works-list --filter publication_year:2024 --select id,title,cited_by_count',
    )
  ) {
    return 0;
  }
  const parsed = parseArgs(argv);
  rejectUnknown(
    parsed,
    ['search', 'filter', 'sort', 'per-page', 'cursor', 'page', 'select'],
    WORKS_LIST_USAGE,
  );
  const params = worksListParams(parsed);
  const result = await callApi(deps, 'works', params);
  const perPage = params['per_page'];

  const meta = (result.data?.['meta'] ?? {}) as Record<string, unknown>;
  const results = Array.isArray(result.data?.['results'])
    ? (result.data['results'] as unknown[])
    : [];
  print(deps, {
    ...base(result),
    count: typeof meta['count'] === 'number' ? meta['count'] : null,
    page: typeof meta['page'] === 'number' ? meta['page'] : null,
    perPage: Number(perPage),
    nextCursor: typeof meta['next_cursor'] === 'string' ? meta['next_cursor'] : null,
    results: results.map((work) => normalizeWork(work)),
  });
  return exitCodeFor(result.status);
};

const WORK_ID = /^W\d+$/u;
const DOI = /^10\.\d{4,9}\/\S+$/u;

export const workPath = (id: string | undefined, doi: string | undefined): string => {
  if ((id === undefined) === (doi === undefined)) {
    throw usageError(`give exactly one of --id or --doi. Usage: ${WORK_GET_USAGE}`);
  }
  if (id !== undefined) {
    const shortId = id.replace(/^https:\/\/openalex\.org\//u, '');
    if (!WORK_ID.test(shortId)) throw usageError('--id must look like W2741809807');
    return `works/${shortId}`;
  }
  const bare = (doi ?? '').replace(/^https?:\/\/(?:dx\.)?doi\.org\//iu, '').replace(/^doi:/iu, '');
  if (!DOI.test(bare)) throw usageError('--doi must look like 10.1234/abc');
  return `works/doi:${bare}`;
};

export const runWorkGet = async (argv: readonly string[], deps: Deps): Promise<number> => {
  if (
    printHelpIfRequested(
      argv,
      WORK_GET_USAGE,
      deps.output,
      'work-get --id W2741809807',
      'work-get --doi 10.1234/abc --select id,title',
    )
  ) {
    return 0;
  }
  const parsed = parseArgs(argv);
  rejectUnknown(parsed, ['id', 'doi', 'select'], WORK_GET_USAGE);
  const path = workPath(
    optionalString(parsed, 'id', WORK_GET_USAGE),
    optionalString(parsed, 'doi', WORK_GET_USAGE),
  );
  const result = await callApi(deps, path, {
    select: checkSelect(optionalString(parsed, 'select', WORK_GET_USAGE)),
  });
  print(deps, {
    ...base(result),
    work: result.data === undefined ? null : normalizeWork(result.data),
  });
  return exitCodeFor(result.status);
};

export const runBudgetGet = async (argv: readonly string[], deps: Deps): Promise<number> => {
  if (printHelpIfRequested(argv, 'budget-get', deps.output, 'budget-get')) return 0;
  rejectUnknown(parseArgs(argv), [], 'budget-get');
  const result = await callApi(deps, `works/${BUDGET_PROBE_WORK}`, { select: 'id' });
  print(deps, base(result));
  return exitCodeFor(result.status);
};
