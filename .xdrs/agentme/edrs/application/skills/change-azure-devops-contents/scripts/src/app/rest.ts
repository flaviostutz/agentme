import { ADO_RESOURCE, API_VERSION } from '../shared/constants';

import type { Deps } from './ports';

type RestOptions = {
  method: 'GET' | 'POST' | 'PATCH';
  uri: string;
  version?: string;
  body?: unknown;
  contentType?: string;
};

// Calls `az rest`; a JSON body goes through a temp file so no text passes through a shell.
export const rest = async <T>(deps: Deps, options: RestOptions): Promise<T> => {
  const { method, uri, version = API_VERSION, body, contentType } = options;
  const sep = uri.includes('?') ? '&' : '?';
  const args = [
    'rest',
    '--resource',
    ADO_RESOURCE,
    '--method',
    method,
    '--uri',
    `${uri}${sep}api-version=${version}`,
  ];
  if (body === undefined) return JSON.parse((await deps.az.run(args)) || 'null') as T;
  if (contentType) args.push('--headers', `Content-Type=${contentType}`);
  return deps.bodyFile.withFile(
    JSON.stringify(body),
    async (file) => JSON.parse((await deps.az.run([...args, '--body', `@${file}`])) || 'null') as T,
  );
};

const MAX_CODE_POINT = 1_114_111;

// Plain text of a HTML fragment, used to compare content that Azure DevOps may re-format.
export const plainText = (html: string | undefined | null): string =>
  (html ?? '')
    .replaceAll(/<[^>]+>/g, ' ')
    .replaceAll('&nbsp;', ' ')
    .replaceAll('&lt;', '<')
    .replaceAll('&gt;', '>')
    .replaceAll('&quot;', '"')
    .replaceAll('&#39;', "'")
    .replaceAll(/&#(x[\da-f]+|\d+);/gi, (whole, code: string) => {
      const point =
        code.startsWith('x') || code.startsWith('X')
          ? Number.parseInt(code.slice(1), 16)
          : Number(code);
      return point <= MAX_CODE_POINT ? String.fromCodePoint(point) : whole;
    })
    .replaceAll('&amp;', '&')
    .replaceAll(/\s+/g, ' ')
    .trim();
