import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';

import { httpConnector } from './http';

describe('httpConnector', () => {
  let server: Server;
  let base = '';

  beforeAll(async () => {
    server = createServer((request, response) => {
      if (request.url === '/missing') {
        response.writeHead(404);
        response.end();
        return;
      }
      response.writeHead(200, { 'content-type': 'application/pdf' });
      response.end('%PDF-1.4 hello');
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

  it('refuses a non-https final URL', async () => {
    await expect(httpConnector.download(`${base}/p.pdf`, 100)).rejects.toThrow(/https/);
  });
});
