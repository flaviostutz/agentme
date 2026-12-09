import type { Deps, HttpResponse } from './ports';

export type World = {
  deps: Deps;
  stdout: string[];
  stderr: string[];
  urls: string[];
};

export const BUDGET_HEADERS: Record<string, string> = {
  'x-ratelimit-cost-usd': '0.001',
  'x-ratelimit-remaining-usd': '0.0979',
  'x-ratelimit-limit-usd': '0.1',
  'x-ratelimit-remaining': '979',
  'x-ratelimit-reset': '46876',
};

export const jsonResponse = (
  status: number,
  body: unknown,
  headers = BUDGET_HEADERS,
): HttpResponse => ({
  status,
  headers,
  body: JSON.stringify(body),
});

type Options = {
  http?: (url: string) => HttpResponse;
  apiKey?: string;
  baseUrl?: string;
};

export const createWorld = (options: Options = {}): World => {
  const world: World = { deps: undefined as unknown as Deps, stdout: [], stderr: [], urls: [] };
  world.deps = {
    baseUrl: options.baseUrl ?? 'https://api.openalex.org',
    key: { apiKey: (): string | undefined => options.apiKey },
    http: {
      get: async (url): Promise<HttpResponse> => {
        world.urls.push(url);
        if (!options.http) throw new Error('unexpected http call');
        return options.http(url);
      },
    },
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

export const stdoutJson = (world: World): Record<string, unknown> =>
  JSON.parse(world.stdout.join('')) as Record<string, unknown>;
