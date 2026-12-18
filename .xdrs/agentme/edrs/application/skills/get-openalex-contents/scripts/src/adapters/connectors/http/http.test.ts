import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';

import { createThrottle } from '../../../shared/skill-commons';

import { createHttpConnector } from './http';

const httpConnector = createHttpConnector(createThrottle());

describe('httpConnector', () => {
  let server: Server;
  let base = '';

  beforeAll(async () => {
    server = createServer((request, response) => {
      if (request.url === '/away') {
        response.writeHead(302, { location: 'http://localhost:1/elsewhere' });
        response.end();
        return;
      }
      response.writeHead(200, {
        'content-type': 'application/json',
        'X-RateLimit-Cost-USD': '0.001',
      });
      response.end('{"ok":true}');
    });
    await new Promise<void>((resolve) => {
      server.listen(0, '127.0.0.1', resolve);
    });
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => {
      server.close(() => {
        resolve();
      });
    });
  });

  it('returns status, lower-case headers and body', async () => {
    const response = await httpConnector.get(`${base}/works`);
    expect(response.status).toBe(200);
    expect(response.headers['x-ratelimit-cost-usd']).toBe('0.001');
    expect(response.body).toBe('{"ok":true}');
  });

  it('waits on the throttle before the request (happy flow)', async () => {
    const waits: string[] = [];
    const throttled = createHttpConnector({
      wait: async (target): Promise<void> => {
        waits.push(target);
      },
      setMaxRps: (): void => {
        // Not used here.
      },
    });
    await throttled.get(`${base}/works`);
    expect(waits).toEqual([`${base}/works`]);
  });

  it('refuses a redirect to another host', async () => {
    await expect(httpConnector.get(`${base}/away`)).rejects.toThrow();
  });
});
