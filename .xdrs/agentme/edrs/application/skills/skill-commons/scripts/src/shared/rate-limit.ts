// Rate-limit response handling of agentme-edr-129: wait Retry-After (5 s when absent), retry once,
// then stop. Shared by every skill with an HTTP or CLI connector through the skill-commons library skill.
import type { Clock } from './throttle';

export const DEFAULT_RETRY_MS = 5000;
export const MAX_RETRY_MS = 60_000;

export class RateLimitedError extends Error {
  readonly waitMs: number;

  // eslint-disable-next-line unicorn/custom-error-definition
  constructor(message: string, waitMs: number) {
    super(message);
    this.name = 'RateLimitedError';
    this.waitMs = waitMs;
  }
}

// Retry-After is either a number of seconds or an HTTP date.
export const retryAfterMs = (header: string | undefined, nowMs: number): number => {
  if (header === undefined || header.trim() === '') return DEFAULT_RETRY_MS;
  const seconds = Number(header);
  if (Number.isFinite(seconds) && seconds >= 0) return Math.round(seconds * 1000);
  const date = Date.parse(header);
  return Number.isNaN(date) ? DEFAULT_RETRY_MS : Math.max(0, date - nowMs);
};

// Retry-After header of an HTTP response that is rate limited, or undefined when it is not.
export const httpRateLimitWait = (
  status: number,
  headers: Record<string, string>,
  nowMs: number,
): number | undefined => {
  const limited =
    status === 429 ||
    (status === 403 && (headers['x-ratelimit-remaining'] === '0' || 'retry-after' in headers));
  return limited ? retryAfterMs(headers['retry-after'], nowMs) : undefined;
};

// Wait in ms when a CLI error message reports a rate limit, otherwise undefined.
export const cliRateLimitWait = (message: string): number | undefined => {
  if (!/rate limit|too many requests|\b429\b/i.test(message)) return undefined;
  const match = /retry[- ]after[:= ]+(\d+)/i.exec(message);
  return retryAfterMs(match?.[1], 0);
};

// Runs attempt; when the outcome is rate limited waits and runs it once more. A second limited
// outcome, or a wait above 60 s, throws RateLimitedError instead of looping.
export const withRateLimitRetry = async <T>(
  attempt: () => Promise<T>,
  limitedWaitMs: (outcome: T) => number | undefined,
  clock: Clock,
): Promise<T> => {
  const first = await attempt();
  const firstWait = limitedWaitMs(first);
  if (firstWait === undefined) return first;
  if (firstWait > MAX_RETRY_MS) {
    throw new RateLimitedError(
      `rate-limited: retry after ${Math.ceil(firstWait / 1000)} s`,
      firstWait,
    );
  }
  await clock.sleep(firstWait);
  const second = await attempt();
  const secondWait = limitedWaitMs(second);
  if (secondWait !== undefined) {
    throw new RateLimitedError(
      `rate-limited again after waiting ${Math.ceil(firstWait / 1000)} s; ask the user whether to wait longer`,
      secondWait,
    );
  }
  return second;
};
