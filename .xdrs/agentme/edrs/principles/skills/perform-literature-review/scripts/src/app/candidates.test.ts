import {
  bareDoi,
  dedupeKeys,
  fromGrey,
  fromOpenalex,
  inputItems,
  normalizeTitle,
  normalizeUrl,
  runCandidatesMerge,
  oaUrlsOf,
} from './candidates';
import { createWorld, getJson, openalexWork, putJson } from './world_mock';

describe('normalizers', () => {
  it('normalizes DOIs, URLs and titles', () => {
    expect(bareDoi('https://doi.org/10.1000/ABC')).toBe('10.1000/abc');
    expect(bareDoi(null)).toBeNull();
    expect(normalizeUrl('https://www.Example.org/a/b/?utm_source=x&id=2')).toBe(
      'example.org/a/b?id=2',
    );
    expect(normalizeUrl('https://example.org/')).toBe('example.org');
    expect(normalizeTitle('Mudanças  Climáticas: A Review!')).toBe('mudancas climaticas a review');
  });
});

describe('fromOpenalex', () => {
  it('maps OpenAlex fields', () => {
    const draft = fromOpenalex(openalexWork(7), 'search', 'q1', 0);
    expect(draft).toMatchObject({
      openalexId: 'W7',
      doi: '10.1000/w7',
      year: 2019,
      authors: ['Laura J Damschroder'],
      percentile: 0.8,
      oaPdfUrl: 'https://example.org/p.pdf',
      oaUrls: ['https://example.org/p.pdf'],
      referencedWorks: ['W1'],
      biblio: { volume: '4', issue: '1', firstPage: '50', lastPage: null },
    });
    expect(draft.venue).toEqual({
      name: 'Implementation Science',
      isCore: true,
      isInDoaj: true,
      isSuspectedHijacked: false,
      listed: true,
    });
  });

  it('tolerates sparse works', () => {
    const draft = fromOpenalex(
      { id: 'https://openalex.org/W9', display_name: 'Only name' },
      'seed',
      null,
      0,
    );
    expect(draft).toMatchObject({
      title: 'Only name',
      venue: null,
      biblio: null,
      year: null,
      authors: [],
      referencedWorks: [],
    });
    expect(fromOpenalex({}, 'seed', null, 0).title).toBe('(untitled)');
  });
});

describe('fromGrey', () => {
  it('maps a grey source', () => {
    const draft = fromGrey(
      {
        url: 'https://www.ipcc.ch/report/ar6/wg2/',
        title: 'AR6 WGII',
        year: 2022,
        publisher: 'IPCC',
        tier: 'T1',
        authors: ['IPCC'],
      },
      0,
      0,
    );
    expect(draft).toMatchObject({
      kind: 'grey',
      greyTier: 'T1',
      publisher: 'IPCC',
      workType: 'report',
    });
  });

  it.each([
    [{ url: 'http://x.org', title: 't', tier: 'T1' }, /https/],
    [{ url: 'https://x.org', title: 't', tier: 'T9' }, /tier/],
    [{ url: 'https://x.org', tier: 'T1' }, /title/],
    ['x', /object/],
  ])('refuses %p', (item, pattern) => {
    expect(() => fromGrey(item, 0, 0)).toThrow(pattern);
  });
});

describe('dedupeKeys and inputItems', () => {
  it('builds keys from DOI, OpenAlex id, URL and title', () => {
    const grey = fromGrey({ url: 'https://example.org/r', title: 'Report', tier: 'T2' }, 0, 0);
    expect(dedupeKeys(grey)).toEqual(['url:example.org/r', 'title:report:']);
  });

  it('accepts arrays, works-list and work-get outputs', () => {
    expect(inputItems([1])).toEqual([1]);
    expect(inputItems({ results: [2] })).toEqual([2]);
    expect(inputItems({ work: { id: 3 } })).toEqual([{ id: 3 }]);
    expect(() => inputItems({ work: null })).toThrow(/input must be/);
  });
});

describe('runCandidatesMerge', () => {
  it('merges, dedupes and stays idempotent', () => {
    const world = createWorld();
    putJson(world, 'in.json', { results: [openalexWork(1), openalexWork(2), openalexWork(1)] });
    expect(
      runCandidatesMerge(
        ['--run', 'run', '--input', 'in.json', '--origin', 'search', '--detail', 'q1'],
        world.deps,
      ),
    ).toBe(0);
    expect(JSON.parse(world.stdout[0] ?? '')).toMatchObject({
      received: 3,
      added: 2,
      duplicates: 1,
      total: 2,
    });
    runCandidatesMerge(
      ['--run', 'run', '--input', 'in.json', '--origin', 'search', '--detail', 'q1'],
      world.deps,
    );
    const log = getJson(world, 'run/data/merge-log.json') as {
      received: number;
      duplicates: number;
    }[];
    expect(log).toHaveLength(1);
    expect(log[0]).toMatchObject({ received: 3, duplicates: 1 });
    const candidates = getJson(world, 'run/data/candidates.json') as { id: string }[];
    expect(candidates.map((item) => item.id)).toEqual(['S1', 'S2']);
  });

  it('merges grey sources and DOI variants', () => {
    const world = createWorld();
    putJson(world, 'g.json', [{ url: 'https://example.org/r', title: 'Report', tier: 'T2' }]);
    runCandidatesMerge(
      ['--run', 'run', '--input', 'g.json', '--origin', 'grey', '--round', '1'],
      world.deps,
    );
    putJson(world, 's.json', { work: openalexWork(5, { doi: 'https://doi.org/10.1000/w5' }) });
    putJson(world, 's2.json', { work: openalexWork(6, { doi: 'https://DOI.org/10.1000/W5' }) });
    runCandidatesMerge(['--run', 'run', '--input', 's.json', '--origin', 'seed'], world.deps);
    runCandidatesMerge(['--run', 'run', '--input', 's2.json', '--origin', 'seed'], world.deps);
    expect(JSON.parse(world.stdout[2] ?? '')).toMatchObject({ added: 0, duplicates: 1, total: 2 });
  });

  it.each([
    [['--run', 'missing', '--input', 'x', '--origin', 'search'], /does not exist/],
    [['--run', 'run', '--input', 'x', '--origin', 'child'], /child-import/],
    [['--run', 'run', '--input', 'x', '--origin', 'nope'], /--origin/],
    [['--run', 'run', '--input', 'x', '--origin', 'search', '--round', '9'], /--round/],
  ])('refuses %p', (argv, pattern) => {
    expect(() => runCandidatesMerge(argv, createWorld().deps)).toThrow(pattern);
  });
});

describe('oaUrlsOf', () => {
  it('orders PDFs before landing pages, keeps https and drops duplicates', () => {
    expect(
      oaUrlsOf({
        best_oa_location: {
          pdf_url: 'https://pub.org/a.pdf',
          landing_page_url: 'https://pub.org/a',
        },
        locations: [
          { is_oa: true, pdf_url: 'https://repo.org/a.pdf', landing_page_url: 'http://repo.org/a' },
          { is_oa: false, pdf_url: 'https://closed.org/a.pdf' },
          { is_oa: true, pdf_url: 'https://pub.org/a.pdf' },
        ],
      }),
    ).toEqual(['https://pub.org/a.pdf', 'https://repo.org/a.pdf', 'https://pub.org/a']);
    expect(oaUrlsOf({})).toEqual([]);
  });
});
