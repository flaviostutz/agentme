// Fair-use throttle of agentme-edr-129 (at most 2 requests per second per host, one request at a
// time). Shared by every skill that sends requests to external hosts through the skill-commons
// library skill (agentme-edr-005 rule 02); change this file only through that policy.

export const DEFAULT_MAX_RPS = 2;

export type Clock = {
  now: () => number;
  sleep: (ms: number) => Promise<void>;
};

export type Throttle = {
  // Resolves when a request to the target (URL or hostname) may start.
  wait: (target: string) => Promise<void>;
  // Applies a user-approved rate for the rest of this run.
  setMaxRps: (maxRps: number) => void;
};

export const systemClock: Clock = {
  now: () => Date.now(),
  sleep: async (ms): Promise<void> => {
    await new Promise<void>((resolve) => {
      setTimeout(resolve, ms);
    });
  },
};

const LOCAL_HOST = /^(localhost|127(\.\d{1,3}){3}|\[?::1\]?)$/;

export const hostOf = (target: string): string => {
  try {
    const hostname = new URL(target).hostname.toLowerCase();
    if (hostname !== '') return hostname;
  } catch {
    // Not a URL: the target is already a hostname.
  }
  return target.toLowerCase();
};

export const isLocalHost = (host: string): boolean => LOCAL_HOST.test(host);

// Builds the error that a skill throws for invalid input, so each skill keeps its own exit code.
export type FailFactory = (message: string) => Error;

export const parseMaxRps = (raw: string, fail: FailFactory): number => {
  const value = Number(raw);
  if (raw.trim() === '' || !Number.isFinite(value) || value <= 0) {
    throw fail(`--max-rps must be a number above 0, got: ${raw}`);
  }
  return value;
};

// Removes `--max-rps <n>` from argv. The flag is only for a rate the user asked for in this task.
export const extractMaxRps = (
  argv: readonly string[],
  fail: FailFactory,
): { maxRps: number | undefined; rest: string[] } => {
  const rest: string[] = [];
  let maxRps: number | undefined;
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index] ?? '';
    if (arg === '--max-rps') {
      const value = argv[index + 1];
      if (value === undefined || value.startsWith('--')) {
        throw fail('--max-rps needs a number above 0');
      }
      maxRps = parseMaxRps(value, fail);
      index += 1;
    } else {
      rest.push(arg);
    }
  }
  return { maxRps, rest };
};

export const createThrottle = (
  clock: Clock = systemClock,
  initialMaxRps: number = DEFAULT_MAX_RPS,
): Throttle => {
  let intervalMs = 1000 / initialMaxRps;
  const nextFree = new Map<string, number>();
  return {
    wait: async (target): Promise<void> => {
      const host = hostOf(target);
      if (isLocalHost(host)) return;
      const now = clock.now();
      const start = Math.max(now, nextFree.get(host) ?? 0);
      // The slot is reserved before sleeping so concurrent callers queue behind each other.
      nextFree.set(host, start + intervalMs);
      if (start > now) await clock.sleep(start - now);
    },
    setMaxRps: (maxRps): void => {
      intervalMs = 1000 / maxRps;
    },
  };
};
