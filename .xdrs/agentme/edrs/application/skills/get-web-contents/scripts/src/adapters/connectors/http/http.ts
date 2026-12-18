import type { HttpPort, HttpResult } from '../../../app/ports';
import {
  httpRateLimitWait,
  RateLimitedError,
  withRateLimitRetry,
} from '../../../shared/skill-commons';
import { systemClock, type Clock, type Throttle } from '../../../shared/skill-commons';

const readLimited = async (
  response: Response,
  maxBytes: number,
): Promise<Uint8Array | undefined> => {
  const declared = Number(response.headers.get('content-length') ?? 0);
  if (declared > maxBytes) return undefined;
  const buffer = new Uint8Array(await response.arrayBuffer());
  return buffer.byteLength > maxBytes ? undefined : buffer;
};

type Attempt = { result: HttpResult; headers: Record<string, string> };

// Plain GET with no credentials and no automatic redirects. Waits on the fair-use throttle before
// each request and retries a rate-limited response once (agentme-edr-129).
export const createHttpConnector = (throttle: Throttle, clock: Clock = systemClock): HttpPort => ({
  get: async (url, maxBytes): Promise<HttpResult> => {
    let last: Attempt | undefined;
    const attempt = async (): Promise<Attempt> => {
      await throttle.wait(url);
      const response = await fetch(url, {
        redirect: 'manual',
        signal: AbortSignal.timeout(30_000),
        headers: { 'user-agent': 'Mozilla/5.0 (compatible; agentme-get-web-contents)' },
      });
      const headers: Record<string, string> = {};
      response.headers.forEach((value, name) => {
        headers[name.toLowerCase()] = value;
      });
      const ok = response.status === 200;
      last = {
        headers,
        result: {
          status: response.status,
          location: response.headers.get('location') ?? undefined,
          contentType: response.headers.get('content-type') ?? undefined,
          bytes: ok ? await readLimited(response, maxBytes) : undefined,
        },
      };
      return last;
    };
    try {
      const outcome = await withRateLimitRetry(
        attempt,
        (item) => httpRateLimitWait(item.result.status, item.headers, clock.now()),
        clock,
      );
      return outcome.result;
    } catch (error) {
      // Still rate limited: the caller reports the HTTP status of the last response.
      if (error instanceof RateLimitedError && last !== undefined) return last.result;
      throw error;
    }
  },
});
