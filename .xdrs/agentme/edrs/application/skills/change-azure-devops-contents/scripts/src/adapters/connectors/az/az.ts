import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

import type { AzPort } from '../../../app/ports';
import {
  cliRateLimitWait,
  hostOf,
  spawnFailure,
  systemClock,
  type Clock,
  type Throttle,
  withRateLimitRetry,
} from '../../../shared/skill-commons';

const execFileAsync = promisify(execFile);

const DEFAULT_HOST = 'dev.azure.com';

const splitBin = (value: string | undefined): { bin: string; prefix: string[] } => {
  const parts = (value ?? 'az').split(' ').filter(Boolean);
  return { bin: parts[0] ?? 'az', prefix: parts.slice(1) };
};

// The host of the first https URL among the arguments (--uri, --organization), else dev.azure.com.
const hostFor = (args: readonly string[]): string => {
  const url = args.find((arg) => arg.startsWith('https://'));
  return url === undefined ? DEFAULT_HOST : hostOf(url);
};

type Outcome = { out: string } | { error: Error & { stderr?: string } };

const failureMessage = (error: Error & { stderr?: string }): string =>
  `${error.stderr ?? ''}\n${error.message}`;

// AZ_BIN lets tests substitute a fake az. Every call waits on the fair-use throttle
// (agentme-edr-129) and a rate-limited call is retried once.
export const createAz = (
  env: Record<string, string | undefined>,
  throttle: Throttle,
  clock: Clock = systemClock,
): AzPort => ({
  run: async (args): Promise<string> => {
    const { bin, prefix } = splitBin(env['AZ_BIN']);
    const attempt = async (): Promise<Outcome> => {
      await throttle.wait(hostFor(args));
      try {
        const pending = execFileAsync(bin, [...prefix, ...args], {
          encoding: 'utf8',
          env,
          maxBuffer: 64 * 1024 * 1024,
        });
        pending.child.stdin?.end();
        const { stdout } = await pending;
        return { out: stdout };
      } catch (error) {
        return { error: spawnFailure(bin, error) };
      }
    };
    const outcome = await withRateLimitRetry(
      attempt,
      (result) => ('error' in result ? cliRateLimitWait(failureMessage(result.error)) : undefined),
      clock,
    );
    if ('error' in outcome) throw outcome.error;
    return outcome.out;
  },
});
