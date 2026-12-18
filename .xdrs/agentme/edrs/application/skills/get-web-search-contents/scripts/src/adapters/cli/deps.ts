import type { Wiring } from '../../app/ports';
import { ExitError, usageError } from '../../shared/errors';
import { createThrottle, extractMaxRps } from '../../shared/skill-commons';
import { playwrightCliBrowser, runPlaywrightCli } from '../connectors/playwright-cli/browser';
import { fsState } from '../connectors/fs/state';

export const defaultWiring = (): Wiring => {
  const throttle = createThrottle();
  return {
    throttle,
    connect: (name, cdpPort) => playwrightCliBrowser(name, cdpPort, runPlaywrightCli, throttle),
    state: fsState,
    clock: {
      now: () => Date.now(),
      sleep: async (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    },
    output: {
      out: (text) => process.stdout.write(text),
      err: (text) => process.stderr.write(text),
    },
  };
};

// Runs one command; usage errors exit 2 and every other failure exits 1.
export const runCli = async (
  command: (argv: readonly string[], wiring: Wiring) => number | Promise<number>,
  argv: readonly string[],
  wiring: Wiring,
): Promise<number> => {
  try {
    // --max-rps is only passed when the user asked for a faster rate in this task (agentme-edr-129).
    const { maxRps, rest } = extractMaxRps(argv, usageError);
    if (maxRps !== undefined) wiring.throttle.setMaxRps(maxRps);
    return await command(rest, wiring);
  } catch (error) {
    wiring.output.err(`Error: ${(error as Error).message}\n`);
    return error instanceof ExitError ? error.code : 1;
  }
};
