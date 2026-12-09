import type { Candidate } from './model';
import type { Deps, Download, ProcessResult } from './ports';

export type World = {
  deps: Deps;
  files: Map<string, string | Uint8Array>;
  dirs: Set<string>;
  stdout: string[];
  stderr: string[];
  procCalls: string[][];
  downloads: string[];
};

type Options = {
  download?: (url: string) => Download;
  proc?: (bin: string, args: readonly string[]) => ProcessResult;
  env?: Record<string, string | undefined>;
  today?: string;
};

export const createWorld = (options: Options = {}): World => {
  const world: World = {
    deps: undefined as unknown as Deps,
    files: new Map(),
    dirs: new Set(['run']),
    stdout: [],
    stderr: [],
    procCalls: [],
    downloads: [],
  };
  world.deps = {
    files: {
      exists: (file): boolean => world.files.has(file) || world.dirs.has(file),
      read: (file): string => {
        const content = world.files.get(file);
        if (content === undefined) throw new Error(`ENOENT ${file}`);
        return typeof content === 'string' ? content : new TextDecoder().decode(content);
      },
      write: (file, content): void => {
        world.files.set(file, content);
      },
      mkdirp: (dir): void => {
        world.dirs.add(dir);
      },
      remove: (file): void => {
        world.files.delete(file);
      },
    },
    http: {
      download: async (url): Promise<Download> => {
        world.downloads.push(url);
        if (!options.download) throw new Error('unexpected download');
        return options.download(url);
      },
    },
    proc: {
      run: (bin, args): ProcessResult => {
        world.procCalls.push([bin, ...args]);
        if (!options.proc) return { code: 127, stdout: '', stderr: 'not found' };
        return options.proc(bin, args);
      },
    },
    clock: { today: (): string => options.today ?? '2026-12-08' },
    env: options.env ?? {},
    output: {
      out: (text): void => {
        world.stdout.push(text);
      },
      err: (text): void => {
        world.stderr.push(text);
      },
    },
  };
  return world;
};

export const putJson = (world: World, file: string, value: unknown): void => {
  world.files.set(file, JSON.stringify(value));
};

export const getJson = (world: World, file: string): unknown =>
  JSON.parse(world.deps.files.read(file)) as unknown;

export const candidate = (overrides: Partial<Candidate> & { id: string }): Candidate => ({
  kind: 'scholarly',
  origin: 'search',
  originDetail: null,
  round: 0,
  openalexId: `W${overrides.id.slice(1)}00`,
  doi: `10.1000/${overrides.id.toLowerCase()}`,
  url: null,
  title: `Title of ${overrides.id}`,
  year: 2018,
  authors: ['Ana Silva', 'Bruno Costa', 'Carla Souza'],
  venue: {
    name: 'Journal of Tests',
    isCore: true,
    isInDoaj: false,
    isSuspectedHijacked: false,
    listed: true,
  },
  publisher: null,
  workType: 'article',
  greyTier: null,
  citedByCount: 100,
  percentile: 0.9,
  fwci: 2,
  isRetracted: false,
  biblio: { volume: '12', issue: '3', firstPage: '45', lastPage: '67' },
  oaPdfUrl: null,
  abstract: 'An abstract.',
  referencedWorks: [],
  ...overrides,
});

export const openalexWork = (
  id: number,
  overrides: Record<string, unknown> = {},
): Record<string, unknown> => ({
  id: `https://openalex.org/W${id}`,
  doi: `https://doi.org/10.1000/W${id}`,
  title: `Carbon sink study ${id}`,
  publication_year: 2019,
  type: 'article',
  cited_by_count: 40,
  fwci: 1.5,
  citation_normalized_percentile: { value: 0.8 },
  is_retracted: false,
  authorships: [{ author: { display_name: 'Laura J Damschroder' } }],
  primary_location: {
    source: {
      display_name: 'Implementation Science',
      is_core: true,
      is_in_doaj: true,
      listed_in: ['doaj'],
    },
  },
  biblio: { volume: '4', issue: '1', first_page: '50', last_page: null },
  best_oa_location: { pdf_url: 'https://example.org/p.pdf' },
  abstract: 'Amazon carbon sink weakening',
  referenced_works: ['https://openalex.org/W1'],
  ...overrides,
});
