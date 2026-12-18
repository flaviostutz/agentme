import type { HttpPort, HttpResponse } from '../../../app/ports';
import type { Throttle } from '../../../shared/skill-commons';

const TIMEOUT_MS = 60_000;

// Plain GET; a redirect is followed only when it stays on the same host.
export const createHttpConnector = (throttle: Throttle): HttpPort => ({
  get: async (url): Promise<HttpResponse> => {
    const requested = new URL(url);
    await throttle.wait(url);
    const response = await fetch(url, {
      redirect: 'follow',
      signal: AbortSignal.timeout(TIMEOUT_MS),
      headers: { accept: 'application/json' },
    });
    if (response.url !== '' && new URL(response.url).hostname !== requested.hostname) {
      throw new Error('OpenAlex redirected to another host; refused');
    }
    const headers: Record<string, string> = {};
    response.headers.forEach((value, name) => {
      headers[name.toLowerCase()] = value;
    });
    return { status: response.status, headers, body: await response.text() };
  },
});
