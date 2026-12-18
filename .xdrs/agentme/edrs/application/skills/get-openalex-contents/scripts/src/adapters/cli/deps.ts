import { DEFAULT_BASE_URL } from '../../app/openalex';
import type { Deps } from '../../app/ports';
import { ExitError, usageError } from '../../shared/errors';
import { createThrottle, extractMaxRps, systemClock } from '../../shared/skill-commons';
import { createHttpConnector } from '../connectors/http/http';
import { createKeychain } from '../connectors/keychain/keychain';

// OPENALEX_BASE_URL lets tests point at a local server; the app still validates it.
export const defaultDeps = (): Deps => {
  const throttle = createThrottle();
  return {
    http: createHttpConnector(throttle),
    throttle,
    clock: systemClock,
    key: createKeychain(process.env),
    baseUrl: process.env['OPENALEX_BASE_URL'] ?? DEFAULT_BASE_URL,
    output: {
      out: (text) => process.stdout.write(text),
      err: (text) => process.stderr.write(text),
    },
  };
};

// Runs one command; usage errors exit 2 and every other failure exits 1.
export const runCli = async (
  command: (argv: readonly string[], deps: Deps) => Promise<number>,
  argv: readonly string[],
  deps: Deps,
): Promise<number> => {
  try {
    // --max-rps is only passed when the user asked for a faster rate in this task (agentme-edr-129).
    const { maxRps, rest } = extractMaxRps(argv, usageError);
    if (maxRps !== undefined) deps.throttle.setMaxRps(maxRps);
    return await command(rest, deps);
  } catch (error) {
    deps.output.err(`Error: ${(error as Error).message}\n`);
    return error instanceof ExitError ? error.code : 1;
  }
};
