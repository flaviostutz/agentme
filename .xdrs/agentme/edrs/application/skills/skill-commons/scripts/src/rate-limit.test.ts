import {
  cliRateLimitWait,
  httpRateLimitWait,
  retryAfterMs,
  withRateLimitRetry,
} from './rate-limit';
import type { Clock } from './throttle';

const fakeClock = (): { clock: Clock; sleeps: number[] } => {
  const sleeps: number[] = [];
  return {
    sleeps,
    clock: {
      now: () => 0,
      sleep: async (ms) => {
        sleeps.push(ms);
      },
    },
  };
};

describe('retryAfterMs', () => {
  it('reads seconds, dates and falls back to 5 s', () => {
    expect(retryAfterMs('3', 0)).toBe(3000);
    expect(retryAfterMs('Thu, 01 Jan 1970 00:00:10 GMT', 4000)).toBe(6000);
    expect(retryAfterMs(undefined, 0)).toBe(5000);
    expect(retryAfterMs('soon', 0)).toBe(5000);
  });
});

describe('rate-limit detection', () => {
  it('detects HTTP 429 and 403 with a rate-limit header only', () => {
    expect(httpRateLimitWait(429, { 'retry-after': '3' }, 0)).toBe(3000);
    expect(httpRateLimitWait(403, { 'x-ratelimit-remaining': '0' }, 0)).toBe(5000);
    expect(httpRateLimitWait(403, {}, 0)).toBeUndefined();
    expect(httpRateLimitWait(200, {}, 0)).toBeUndefined();
  });

  it('detects CLI rate-limit messages', () => {
    expect(cliRateLimitWait('HTTP 403: API rate limit exceeded')).toBe(5000);
    expect(cliRateLimitWait('TF400733: too many requests, retry-after: 7')).toBe(7000);
    expect(cliRateLimitWait('not found')).toBeUndefined();
  });
});

describe('withRateLimitRetry', () => {
  it('waits Retry-After and retries once (integration)', async () => {
    const fake = fakeClock();
    const outcomes = [429, 200];
    const result = await withRateLimitRetry(
      async () => outcomes.shift() ?? 0,
      (status) => (status === 429 ? 3000 : undefined),
      fake.clock,
    );
    expect(result).toBe(200);
    expect(fake.sleeps).toEqual([3000]);
  });

  it('does not retry when the first outcome is fine (happy flow)', async () => {
    const fake = fakeClock();
    const attempt = jest.fn(async () => 200);
    await withRateLimitRetry(attempt, (): number | undefined => undefined, fake.clock);
    expect(attempt).toHaveBeenCalledTimes(1);
    expect(fake.sleeps).toEqual([]);
  });

  it('stops after a second rate-limited outcome without looping (edge case)', async () => {
    const fake = fakeClock();
    const attempt = jest.fn(async () => 429);
    await expect(withRateLimitRetry(attempt, () => 1000, fake.clock)).rejects.toThrow(
      'rate-limited again',
    );
    expect(attempt).toHaveBeenCalledTimes(2);
  });

  it('does not wait when Retry-After is above 60 s (edge case)', async () => {
    const fake = fakeClock();
    const attempt = jest.fn(async () => 429);
    await expect(withRateLimitRetry(attempt, () => 3_600_000, fake.clock)).rejects.toThrow(
      'retry after 3600 s',
    );
    expect(attempt).toHaveBeenCalledTimes(1);
    expect(fake.sleeps).toEqual([]);
  });
});
