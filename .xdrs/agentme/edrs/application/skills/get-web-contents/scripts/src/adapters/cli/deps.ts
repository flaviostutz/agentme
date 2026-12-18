import type { Deps } from '../../app/ports';
import { ExitError, usageError } from '../../shared/errors';
import { createThrottle, extractMaxRps } from '../../shared/skill-commons';
import { dnsConnector } from '../connectors/dns/dns';
import { createHttpConnector } from '../connectors/http/http';

export const defaultDeps = (): Deps => {
  const throttle = createThrottle();
  return {
    throttle,
    http: createHttpConnector(throttle),
    dns: dnsConnector,
    output: {
      out: (text) => process.stdout.write(text),
      err: (text) => process.stderr.write(text),
    },
  };
};

// Runs one command; usage errors exit 2 and every other failure exits 1.
export const runCli = async (
  command: (argv: readonly string[], deps: Deps) => number | Promise<number>,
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
