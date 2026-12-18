import { ADO_RESOURCE, API_VERSION } from '../shared/constants';

import type { AzPort } from './ports';

// `az rest` cannot derive the Azure DevOps AAD resource from the URL, so it is always passed.
export const restArgs = (method: 'GET', uri: string, version: string): string[] => {
  const sep = uri.includes('?') ? '&' : '?';
  return [
    'rest',
    '--resource',
    ADO_RESOURCE,
    '--method',
    method,
    '--uri',
    `${uri}${sep}api-version=${version}`,
  ];
};

export const restGet = async <T>(az: AzPort, uri: string, version = API_VERSION): Promise<T> =>
  JSON.parse(await az.run(restArgs('GET', uri, version))) as T;

// Reads a `{ value: [...] }` list response; a missing value is an empty list.
export const restValues = async <T>(az: AzPort, uri: string): Promise<T[]> => {
  const found = await restGet<{ value?: T[] }>(az, uri);
  return found.value ?? [];
};
