import type { Clock, Throttle } from '../shared/skill-commons';

export type Output = {
  out: (text: string) => void;
  err: (text: string) => void;
};

export type HttpResponse = {
  status: number;
  // Lower-case header names.
  headers: Record<string, string>;
  body: string;
};

// Outbound connector for credential-less HTTPS GET requests to the OpenAlex API.
export type HttpPort = {
  get: (url: string) => Promise<HttpResponse>;
};

// Reads the optional OpenAlex API key; undefined means keyless mode. Never prints the key.
export type KeyPort = {
  apiKey: () => string | undefined;
};

export type Deps = {
  http: HttpPort;
  // Fair-use throttle (agentme-edr-129); the http connector waits on it before each request.
  throttle: Throttle;
  clock: Clock;
  key: KeyPort;
  output: Output;
  baseUrl: string;
};
