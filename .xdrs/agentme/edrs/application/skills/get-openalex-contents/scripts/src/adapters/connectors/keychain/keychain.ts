import { execFileSync } from 'node:child_process';

import type { KeyPort } from '../../../app/ports';

export const KEYCHAIN_SERVICE = 'get-openalex-contents';
export const KEYCHAIN_ACCOUNT = 'api-key';
const DEFAULT_BIN = 'npx -y cross-keychain@2.0.0';

const splitBin = (value: string | undefined): { bin: string; prefix: string[] } => {
  const parts = (value ?? DEFAULT_BIN).split(' ').filter(Boolean);
  return { bin: parts[0] ?? 'npx', prefix: parts.slice(1) };
};

// Reads the key from the OS keychain (agentme-edr-124). Missing key or keychain -> keyless mode.
// OPENALEX_NO_KEY=1 forces keyless mode; OPENALEX_KEYCHAIN_BIN substitutes the CLI in tests.
export const createKeychain = (env: Record<string, string | undefined>): KeyPort => {
  let cached: { value: string | undefined } | undefined;
  return {
    apiKey: (): string | undefined => {
      if (cached !== undefined) return cached.value;
      if (env['OPENALEX_NO_KEY'] === '1') {
        cached = { value: undefined };
        return undefined;
      }
      const { bin, prefix } = splitBin(env['OPENALEX_KEYCHAIN_BIN']);
      try {
        const output = execFileSync(bin, [...prefix, 'get', KEYCHAIN_SERVICE, KEYCHAIN_ACCOUNT], {
          encoding: 'utf8',
          stdio: ['ignore', 'pipe', 'ignore'],
          timeout: 120_000,
        }).trim();
        cached = { value: output.length > 0 && !/\s/u.test(output) ? output : undefined };
      } catch {
        cached = { value: undefined };
      }
      return cached.value;
    },
  };
};
