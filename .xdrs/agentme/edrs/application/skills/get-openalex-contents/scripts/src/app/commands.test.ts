import { BUDGET_PROBE_WORK, runBudgetGet, runWorkGet, runWorksList, workPath } from './commands';
import { createWorld, jsonResponse, stdoutJson } from './world_mock';

const listBody = {
  meta: { count: 2, page: null, next_cursor: 'abc' },
  results: [{ id: 'W1', abstract_inverted_index: { Hi: [0] } }, { id: 'W2' }],
};

describe('runWorksList', () => {
  it('searches with a filter and normalizes abstracts', async () => {
    const world = createWorld({ http: () => jsonResponse(200, listBody) });
    const code = await runWorksList(
      [
        '--search',
        'carbon amazon',
        '--filter',
        'cites:W1|W2,type:review',
        '--per-page',
        '50',
        '--cursor',
        '*',
        '--select',
        'id,title,abstract_inverted_index',
      ],
      world.deps,
    );
    expect(code).toBe(0);
    const url = new URL(world.urls[0] ?? '');
    expect(url.pathname).toBe('/works');
    expect(url.searchParams.get('filter')).toBe('cites:W1|W2,type:review');
    expect(url.searchParams.get('per_page')).toBe('50');
    const out = stdoutJson(world);
    expect(out['count']).toBe(2);
    expect(out['nextCursor']).toBe('abc');
    expect(out['results']).toEqual([{ id: 'W1', abstract: 'Hi' }, { id: 'W2' }]);
  });

  it('defaults per-page to 25 and tolerates a missing meta', async () => {
    const world = createWorld({ http: () => jsonResponse(200, {}) });
    expect(
      await runWorksList(
        ['--filter', 'publication_year:>2015', '--sort', 'cited_by_count:desc', '--page', '2'],
        world.deps,
      ),
    ).toBe(0);
    const out = stdoutJson(world);
    expect(out['perPage']).toBe(25);
    expect(out['count']).toBeNull();
    expect(out['results']).toEqual([]);
  });

  it('prints the budget-exhausted status and exits 1', async () => {
    const world = createWorld({
      http: () => jsonResponse(429, {}, { 'x-ratelimit-remaining-usd': '0' }),
    });
    expect(await runWorksList(['--search', 'x'], world.deps)).toBe(1);
    expect(stdoutJson(world)['status']).toBe('budget-exhausted');
  });

  it('accepts an openalex_id filter with 100 ids', async () => {
    const world = createWorld({ http: () => jsonResponse(200, listBody) });
    const ids = Array.from({ length: 100 }, (_, index) => `W${String(1_000_000_000 + index)}`);
    expect(await runWorksList(['--filter', `openalex_id:${ids.join('|')}`], world.deps)).toBe(0);
    expect(world.urls).toHaveLength(1);
  });

  it.each([
    [[], /--search or --filter/],
    [['--search', 'x', '--bogus', '1'], /unknown flag/],
    [['--search'], /needs a value/],
    [['--filter', 'a;b'], /unsupported characters/],
    [['--filter', `openalex_id:${'W1234567890|'.repeat(130)}`], /longer than 1500/],
    [['--search', 'x', '--sort', 'DROP TABLE'], /--sort/],
    [['--search', 'x', '--page', '1', '--cursor', '*'], /not both/],
    [['--search', 'x', '--per-page', '500'], /1 to 200/],
    [['--search', 'x', '--select', 'id;title'], /--select/],
    [['--search', 'mail me at a@b.co'], /personal data/],
  ])('refuses %p', async (argv, pattern) => {
    const world = createWorld();
    await expect(runWorksList(argv, world.deps)).rejects.toThrow(pattern);
    expect(world.urls).toHaveLength(0);
  });
});

describe('workPath', () => {
  it('builds id and DOI paths', () => {
    expect(workPath('W123', undefined)).toBe('works/W123');
    expect(workPath('https://openalex.org/W123', undefined)).toBe('works/W123');
    expect(workPath(undefined, 'https://doi.org/10.1186/1748-5908-4-50')).toBe(
      'works/doi:10.1186/1748-5908-4-50',
    );
    expect(workPath(undefined, 'doi:10.1000/x')).toBe('works/doi:10.1000/x');
  });

  it('refuses ambiguous or malformed ids', () => {
    expect(() => workPath(undefined, undefined)).toThrow(/exactly one/);
    expect(() => workPath('W1', '10.1/x')).toThrow(/exactly one/);
    expect(() => workPath('123', undefined)).toThrow(/--id/);
    expect(() => workPath(undefined, 'abc')).toThrow(/--doi/);
  });
});

describe('runWorkGet', () => {
  it('prints one normalized work', async () => {
    const world = createWorld({
      http: () => jsonResponse(200, { id: 'W1', abstract_inverted_index: { a: [0] } }),
    });
    expect(
      await runWorkGet(
        ['--doi', '10.1000/x', '--select', 'id,abstract_inverted_index'],
        world.deps,
      ),
    ).toBe(0);
    expect(stdoutJson(world)['work']).toEqual({ id: 'W1', abstract: 'a' });
  });

  it('reports not-found with a null work and exit 0', async () => {
    const world = createWorld({ http: () => jsonResponse(404, { message: 'Work W9 not found' }) });
    expect(await runWorkGet(['--id', 'W9'], world.deps)).toBe(0);
    const out = stdoutJson(world);
    expect(out['status']).toBe('not-found');
    expect(out['work']).toBeNull();
  });
});

describe('runBudgetGet', () => {
  it('probes a free single-work GET and prints only the budget', async () => {
    const world = createWorld({ http: () => jsonResponse(200, { id: 'W' }) });
    expect(await runBudgetGet([], world.deps)).toBe(0);
    expect(world.urls[0]).toContain(`/works/${BUDGET_PROBE_WORK}?select=id`);
    const out = stdoutJson(world);
    expect(Object.keys(out)).toEqual(['status', 'budget']);
  });

  it('refuses flags', async () => {
    await expect(runBudgetGet(['--x'], createWorld().deps)).rejects.toThrow(/unknown flag/);
  });
});

describe('--help (agentme-edr-104)', () => {
  it.each([
    ['works-list', runWorksList],
    ['work-get', runWorkGet],
    ['budget-get', runBudgetGet],
  ])('%s prints usage and examples to stdout, exits 0 and makes no request', async (name, run) => {
    const world = createWorld();
    expect(await run(['--help'], world.deps)).toBe(0);
    expect(world.stdout.join('')).toContain(`Usage: ${name}`);
    expect(world.stdout.join('')).toContain(`Examples:\n  ${name}`);
    expect(world.stderr).toEqual([]);
    expect(world.urls).toEqual([]);
  });
});
