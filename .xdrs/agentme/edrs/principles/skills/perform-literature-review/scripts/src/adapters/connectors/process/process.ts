import { spawnSync } from 'node:child_process';

import type { ProcessPort } from '../../../app/ports';

// Runs a program with an argument array, never through a shell; a missing program yields code 127.
export const processConnector: ProcessPort = {
  run: (bin, args, timeoutMs) => {
    const result = spawnSync(bin, [...args], {
      encoding: 'utf8',
      timeout: timeoutMs,
      maxBuffer: 256 * 1024 * 1024,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    if (result.error !== undefined) return { code: 127, stdout: '', stderr: result.error.message };
    return { code: result.status ?? 1, stdout: result.stdout, stderr: result.stderr };
  },
};
