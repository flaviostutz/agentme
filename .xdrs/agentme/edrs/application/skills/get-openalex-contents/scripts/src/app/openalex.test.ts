import { createWorld, jsonResponse } from './world_mock';
import {
  assertSafeQuery,
  buildUrl,
  callApi,
  exitCodeFor,
  normalizeWork,
  parseBudget,
  rebuildAbstract,
  validateBaseUrl,
} from './openalex';

describe('validateBaseUrl', () => {
  it('accepts the https API and local test servers', () => {
    expect(validateBaseUrl('https://api.openalex.org/')).toBe('https://api.openalex.org');
    expect(validateBaseUrl('http://127.0.0.1:8080')).toBe('http://127.0.0.1:8080');
    expect(validateBaseUrl('http://localhost:1')).toBe('http://localhost:1');
  });

  it('refuses a foreign host or plain http to the API', () => {
    expect(() => validateBaseUrl('https://evil.example.com')).toThrow(/base URL/);
    expect(() => validateBaseUrl('http://api.openalex.org')).toThrow(/base URL/);
  });
});

describe('assertSafeQuery', () => {
  it('trims and returns generic text', () => {
    expect(assertSafeQuery('  carbon sequestration amazon ', 'search')).toBe(
      'carbon sequestration amazon',
    );
  });

  it.each([
    ['', /empty/],
    ['x'.repeat(301), /longer than/],
    ['contact jane.doe@example.com', /personal data/],
    ['ghp_abcdefghijklmnopqrstuvwxyz0123456789', /personal data/],
    ['password: hunter2', /personal data/],
  ])('refuses %p', (text, pattern) => {
    expect(() => assertSafeQuery(text, 'search')).toThrow(pattern);
  });
});

describe('parseBudget', () => {
  it('reads numbers and keeps missing headers as null', () => {
    expect(
      parseBudget({ 'x-ratelimit-cost-usd': '0.001', 'x-ratelimit-remaining-usd': 'abc' }, true),
    ).toEqual({
      keyed: true,
      costUsd: 0.001,
      remainingUsd: null,
      limitUsd: null,
      remainingRequests: null,
      resetSeconds: null,
    });
  });
});

describe('rebuildAbstract', () => {
  it('orders words by position', () => {
    expect(rebuildAbstract({ world: [1], Hello: [0], again: [3], hello: [2] })).toBe(
      'Hello world hello again',
    );
  });

  it('returns null for missing or empty input', () => {
    expect(rebuildAbstract(null)).toBeNull();
    expect(rebuildAbstract({})).toBeNull();
    expect(rebuildAbstract({ bad: 'x', mixed: ['a', 0] })).toBe('mixed');
  });
});

describe('normalizeWork', () => {
  it('replaces the inverted index with plain text', () => {
    expect(normalizeWork({ id: 'W1', abstract_inverted_index: { a: [0] } })).toEqual({
      id: 'W1',
      abstract: 'a',
    });
  });

  it('leaves other values untouched', () => {
    expect(normalizeWork({ id: 'W1' })).toEqual({ id: 'W1' });
    expect(normalizeWork('x')).toBe('x');
    expect(normalizeWork(null)).toBeNull();
  });
});

describe('buildUrl', () => {
  it('adds params and the key, skipping undefined values', () => {
    const url = buildUrl(
      'https://api.openalex.org',
      'works',
      { search: 'a b', page: undefined },
      'k1',
    );
    expect(url).toBe('https://api.openalex.org/works?search=a+b&api_key=k1');
  });
});

describe('callApi', () => {
  it('returns ok data with the budget', async () => {
    const world = createWorld({ http: () => jsonResponse(200, { id: 'W1' }) });
    const result = await callApi(world.deps, 'works/W1', {});
    expect(result.status).toBe('ok');
    expect(result.data).toEqual({ id: 'W1' });
    expect(result.budget.keyed).toBe(false);
  });

  it.each([
    [404, 'not-found', /not found/],
    [402, 'budget-exhausted', /setup-secrets/],
    [429, 'rate-limited', /rate-limited again/],
    [400, 'invalid-query', /foo is not a valid field/],
    [500, 'error', /HTTP 500/],
  ])('maps HTTP %p to %p', async (code, status, message) => {
    const messages: Record<number, string> = {
      404: 'Work W9 not found',
      400: 'foo is not a valid field',
    };
    const body = messages[code] === undefined ? {} : { message: messages[code] };
    const world = createWorld({ http: () => jsonResponse(code, body) });
    const result = await callApi(world.deps, 'works/W9', {});
    expect(result.status).toBe(status);
    expect(result.message).toMatch(message);
    expect(result.data).toBeUndefined();
  });

  it('never puts the key in a message', async () => {
    const world = createWorld({
      apiKey: 'SECRETKEY',
      http: () => ({ status: 500, headers: {}, body: 'not json' }),
    });
    const result = await callApi(world.deps, 'works', {});
    expect(result.message).toBe('HTTP 500');
    expect(result.budget.keyed).toBe(true);
    expect(world.urls[0]).toContain('api_key=SECRETKEY');
  });

  it('handles a JSON body that is not an object', async () => {
    const world = createWorld({ http: () => ({ status: 200, headers: {}, body: '3' }) });
    const result = await callApi(world.deps, 'works', {});
    expect(result.data).toBeUndefined();
  });
});

describe('statusFor on HTTP 429', () => {
  it('reports budget-exhausted only when no budget is left', async () => {
    const world = createWorld({
      http: () => jsonResponse(429, {}, { 'x-ratelimit-remaining-usd': '0' }),
    });
    const result = await callApi(world.deps, 'works', {});
    expect(result.status).toBe('budget-exhausted');
  });

  it('reports rate-limited when budget headers are missing', async () => {
    const world = createWorld({ http: () => jsonResponse(429, {}, {}) });
    const result = await callApi(world.deps, 'works', {});
    expect(result.status).toBe('rate-limited');
    expect(exitCodeFor(result.status)).toBe(1);
  });
});

describe('callApi fair use (agentme-edr-129)', () => {
  it('waits Retry-After and retries once on a short rate limit (integration)', async () => {
    const answers = [
      jsonResponse(429, {}, { 'retry-after': '3' }),
      jsonResponse(200, { id: 'W1' }),
    ];
    const world = createWorld({ http: () => answers.shift() ?? jsonResponse(500, {}) });
    const result = await callApi(world.deps, 'works/W1', {});
    expect(result.status).toBe('ok');
    expect(world.sleeps).toEqual([3000]);
  });

  it('does not wait when Retry-After is above 60 s (edge case)', async () => {
    const world = createWorld({ http: () => jsonResponse(429, {}, { 'retry-after': '3600' }) });
    const result = await callApi(world.deps, 'works/W1', {});
    expect(result.status).toBe('rate-limited');
    expect(result.message).toContain('retry after 3600 s');
    expect(world.sleeps).toEqual([]);
    expect(world.urls).toHaveLength(1);
  });

  it('does not retry a budget-exhausted 429 (edge case)', async () => {
    const world = createWorld({
      http: () => jsonResponse(429, {}, { 'x-ratelimit-remaining-usd': '0' }),
    });
    await callApi(world.deps, 'works/W1', {});
    expect(world.urls).toHaveLength(1);
  });
});

describe('exitCodeFor', () => {
  it('maps statuses to exit codes', () => {
    expect(exitCodeFor('ok')).toBe(0);
    expect(exitCodeFor('not-found')).toBe(0);
    expect(exitCodeFor('invalid-query')).toBe(2);
    expect(exitCodeFor('budget-exhausted')).toBe(1);
    expect(exitCodeFor('error')).toBe(1);
  });
});
