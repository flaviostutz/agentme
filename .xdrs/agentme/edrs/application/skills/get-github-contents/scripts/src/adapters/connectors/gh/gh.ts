import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

import type { GhPort } from '../../../app/ports';
import {
  cliRateLimitWait,
  spawnFailure,
  systemClock,
  type Clock,
  type Throttle,
  withRateLimitRetry,
} from '../../../shared/skill-commons';

const execFileAsync = promisify(execFile);

const DEFAULT_HOST = 'api.github.com';

const splitBin = (value: string | undefined): { bin: string; prefix: string[] } => {
  const parts = (value ?? 'gh').split(' ').filter(Boolean);
  return { bin: parts[0] ?? 'gh', prefix: parts.slice(1) };
};

type Outcome = { out: string } | { error: Error & { stderr?: string } };

const failureMessage = (error: Error & { stderr?: string }): string =>
  `${error.stderr ?? ''}\n${error.message}`;

// GH_BIN lets tests substitute a fake gh; GH_PAGER=cat keeps gh from opening a pager.
// Every call waits on the fair-use throttle (agentme-edr-129) for GH_HOST, or api.github.com.
export const createGh = (
  env: Record<string, string | undefined>,
  throttle: Throttle,
  clock: Clock = systemClock,
): GhPort => ({
  run: async (args): Promise<string> => {
    const { bin, prefix } = splitBin(env['GH_BIN']);
    const attempt = async (): Promise<Outcome> => {
      await throttle.wait(env['GH_HOST'] ?? DEFAULT_HOST);
      try {
        const pending = execFileAsync(bin, [...prefix, ...args], {
          encoding: 'utf8',
          env: { ...env, GH_PAGER: 'cat' },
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
