import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtempSync, readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { createThrottle, type Clock } from '../../../shared/skill-commons';
import { filesConnector } from '../local-fs/files';

import { createHttpConnector } from './http';

const httpConnector = createHttpConnector(createThrottle());

describe('httpConnector', () => {
  it('does not follow redirects and returns the body only for 200 within the limit', async () => {
    const server = createServer((request, response) => {
      if (request.url === '/redirect') response.writeHead(302, { location: '/ok' }).end();
      else if (request.url === '/big')
        response.writeHead(200, { 'content-type': 'image/png' }).end(Buffer.alloc(50));
      else response.writeHead(200, { 'content-type': 'image/png' }).end('hello');
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    try {
      const redirect = await httpConnector.get(`${base}/redirect`, 10);
      expect(redirect).toMatchObject({ status: 302, location: '/ok', bytes: undefined });
      const ok = await httpConnector.get(`${base}/ok`, 10);
      expect(ok.status).toBe(200);
      expect(Buffer.from(ok.bytes ?? []).toString()).toBe('hello');
      const big = await httpConnector.get(`${base}/big`, 10);
      expect(big.bytes).toBeUndefined();
    } finally {
      server.close();
    }
  });
});

describe('httpConnector fair use (agentme-edr-129)', () => {
  const run = async (
    handler: (count: number) => { status: number; headers?: Record<string, string> },
  ): Promise<{ statuses: number[]; sleeps: number[]; waits: string[]; requests: number }> => {
    let requests = 0;
    const server = createServer((_request, response) => {
      requests += 1;
      const { status, headers } = handler(requests);
      response.writeHead(status, headers).end('x');
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/f`;
    const sleeps: number[] = [];
    const waits: string[] = [];
    const clock: Clock = {
      now: () => 0,
      sleep: async (ms): Promise<void> => {
        sleeps.push(ms);
      },
    };
    const connector = createHttpConnector(
      {
        wait: async (target): Promise<void> => {
          waits.push(target);
        },
        setMaxRps: (): void => {
          // Not used here.
        },
      },
      clock,
    );
    try {
      const first = await connector.get(url, 10);
      return { statuses: [first.status], sleeps, waits, requests };
    } finally {
      server.close();
    }
  };

  it('waits on the throttle before the request (happy flow)', async () => {
    const result = await run(() => ({ status: 200 }));
    expect(result.waits).toHaveLength(1);
    expect(result.requests).toBe(1);
  });

  it('waits Retry-After and retries once on 429 (integration)', async () => {
    const result = await run((count) =>
      count === 1 ? { status: 429, headers: { 'retry-after': '2' } } : { status: 200 },
    );
    expect(result).toMatchObject({ statuses: [200], sleeps: [2000], requests: 2 });
    expect(result.waits).toHaveLength(2);
  });

  it('returns the 429 status after a second rate limit without looping (edge case)', async () => {
    const result = await run(() => ({ status: 429 }));
    expect(result).toMatchObject({ statuses: [429], sleeps: [5000], requests: 2 });
  });
});

describe('filesConnector', () => {
  it('creates folders and writes files', () => {
    const dir = path.join(mkdtempSync(path.join(os.tmpdir(), 'ghc-')), 'a', 'b');
    filesConnector.mkdirp(dir);
    filesConnector.write(path.join(dir, 'f.txt'), new TextEncoder().encode('x'));
    expect(readFileSync(path.join(dir, 'f.txt'), 'utf8')).toBe('x');
  });
});
