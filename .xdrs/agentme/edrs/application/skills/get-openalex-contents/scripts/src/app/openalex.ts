import { usageError } from '../shared/errors';
import { RateLimitedError, retryAfterMs, withRateLimitRetry } from '../shared/skill-commons';

import type { Deps, HttpResponse } from './ports';

export const DEFAULT_BASE_URL = 'https://api.openalex.org';

export type Budget = {
  keyed: boolean;
  costUsd: number | null;
  remainingUsd: number | null;
  limitUsd: number | null;
  remainingRequests: number | null;
  resetSeconds: number | null;
};

export type ApiStatus =
  'ok' | 'not-found' | 'budget-exhausted' | 'rate-limited' | 'invalid-query' | 'error';

export type ApiResult = {
  status: ApiStatus;
  budget: Budget;
  data: Record<string, unknown> | undefined;
  message: string | undefined;
};

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1']);

// Only the real API over https, or a local test server, may be called.
export const validateBaseUrl = (baseUrl: string): string => {
  const url = new URL(baseUrl);
  const isApi = url.protocol === 'https:' && url.hostname === 'api.openalex.org';
  const isLocal = LOCAL_HOSTS.has(url.hostname);
  if (!isApi && !isLocal) {
    throw usageError(`base URL must be https://api.openalex.org or a local test server`);
  }
  return url.origin;
};

const EMAIL = /[\w.+-]+@[\w-]+\.[\w.]+/u;
const TOKEN_LIKE = /[\w-]{32,}/u;
const SECRET_WORDS = /\b(?:password|passwd|secret|token|api[_-]?key|bearer)\s*[:=]/iu;
const MAX_QUERY_LENGTH = 300;
// A filter lists OpenAlex ids (about 12 characters each); 100 ids per OR list need about 1,300.
export const MAX_FILTER_LENGTH = 1500;

// Search text leaves the machine, so it must be generic: no emails, tokens or credentials.
export const assertSafeQuery = (
  text: string,
  name: string,
  maxLength: number = MAX_QUERY_LENGTH,
): string => {
  const trimmed = text.trim();
  if (trimmed.length === 0) throw usageError(`--${name} is empty`);
  if (trimmed.length > maxLength) {
    throw usageError(`--${name} is longer than ${maxLength} characters`);
  }
  if (EMAIL.test(trimmed) || TOKEN_LIKE.test(trimmed) || SECRET_WORDS.test(trimmed)) {
    throw usageError(
      `--${name} looks like it contains personal data or a secret; use generic terms`,
    );
  }
  return trimmed;
};

const toNumber = (value: string | undefined): number | null => {
  if (value === undefined || value.trim() === '') return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
};

export const parseBudget = (headers: Record<string, string>, keyed: boolean): Budget => ({
  keyed,
  costUsd: toNumber(headers['x-ratelimit-cost-usd']),
  remainingUsd: toNumber(headers['x-ratelimit-remaining-usd']),
  limitUsd: toNumber(headers['x-ratelimit-limit-usd']),
  remainingRequests: toNumber(headers['x-ratelimit-remaining']),
  resetSeconds: toNumber(headers['x-ratelimit-reset']),
});

// OpenAlex ships abstracts as {word: [positions]}; rebuild the plain text.
export const rebuildAbstract = (inverted: unknown): string | null => {
  if (inverted === null || typeof inverted !== 'object') return null;
  const words: string[] = [];
  for (const [word, positions] of Object.entries(inverted as Record<string, unknown>)) {
    if (!Array.isArray(positions)) continue;
    for (const position of positions) {
      if (typeof position === 'number') words[position] = word;
    }
  }
  const text = words.filter((word) => word !== undefined).join(' ');
  return text.length > 0 ? text : null;
};

// Replaces abstract_inverted_index with a plain `abstract` field when present.
export const normalizeWork = (work: unknown): unknown => {
  if (work === null || typeof work !== 'object') return work;
  const record = work as Record<string, unknown>;
  if (!('abstract_inverted_index' in record)) return work;
  const { abstract_inverted_index: inverted, ...rest } = record;
  return { ...rest, abstract: rebuildAbstract(inverted) };
};

export const buildUrl = (
  baseUrl: string,
  path: string,
  params: Record<string, string | undefined>,
  apiKey: string | undefined,
): string => {
  const url = new URL(path, `${baseUrl}/`);
  for (const [name, value] of Object.entries(params)) {
    if (value !== undefined) url.searchParams.set(name, value);
  }
  if (apiKey !== undefined) url.searchParams.set('api_key', apiKey);
  return url.toString();
};

const parseBody = (response: HttpResponse): Record<string, unknown> | undefined => {
  try {
    const parsed: unknown = JSON.parse(response.body);
    return parsed !== null && typeof parsed === 'object'
      ? (parsed as Record<string, unknown>)
      : undefined;
  } catch {
    return undefined;
  }
};

// A 429 means the daily budget is spent only when the budget headers say so; without them
// (or with money left) it is a short-term rate limit that a single retry after a pause fixes.
export const statusFor = (code: number, budget: Budget): ApiStatus => {
  if (code === 200) return 'ok';
  if (code === 404) return 'not-found';
  if (code === 402) return 'budget-exhausted';
  if (code === 429) {
    return budget.remainingUsd !== null && budget.remainingUsd <= 0
      ? 'budget-exhausted'
      : 'rate-limited';
  }
  if (code === 400) return 'invalid-query';
  return 'error';
};

// Messages never include the request URL, which may carry the API key.
const messageFor = (
  status: ApiStatus,
  code: number,
  body: Record<string, unknown> | undefined,
): string | undefined => {
  if (status === 'ok') return undefined;
  const apiMessage = typeof body?.['message'] === 'string' ? body['message'] : undefined;
  if (status === 'budget-exhausted') {
    return 'OpenAlex budget exhausted for today; store a free API key with `make setup-secrets` or retry after the reset';
  }
  if (status === 'rate-limited') {
    return 'OpenAlex rate limit hit (HTTP 429) with budget left; retried once already, ask the user whether to wait longer';
  }
  return (apiMessage ?? `HTTP ${code}`).slice(0, 500);
};

export const callApi = async (
  deps: Deps,
  path: string,
  params: Record<string, string | undefined>,
): Promise<ApiResult> => {
  const apiKey = deps.key.apiKey();
  const url = buildUrl(validateBaseUrl(deps.baseUrl), path, params, apiKey);
  const build = (response: HttpResponse): ApiResult => {
    const body = parseBody(response);
    const budget = parseBudget(response.headers, apiKey !== undefined);
    const status = statusFor(response.status, budget);
    return {
      status,
      budget,
      data: status === 'ok' ? body : undefined,
      message: messageFor(status, response.status, body),
    };
  };
  // A short rate limit waits Retry-After (5 s when absent) and retries once (agentme-edr-129).
  let last: ApiResult | undefined;
  try {
    return await withRateLimitRetry(
      async () => {
        const response = await deps.http.get(url);
        last = build(response);
        return { response, result: last };
      },
      ({ response, result }) =>
        result.status === 'rate-limited'
          ? retryAfterMs(response.headers['retry-after'], deps.clock.now())
          : undefined,
      deps.clock,
    ).then(({ result }) => result);
  } catch (error) {
    if (error instanceof RateLimitedError && last !== undefined) {
      return { ...last, message: `OpenAlex ${error.message}` };
    }
    throw error;
  }
};

// ok and not-found are normal outcomes; invalid queries are caller errors; the rest are failures.
export const exitCodeFor = (status: ApiStatus): number => {
  if (status === 'ok' || status === 'not-found') return 0;
  if (status === 'invalid-query') return 2;
  return 1;
};
