import { spawnSync } from 'node:child_process';

import type { RunPort } from '../../app/ports';

const MAX_BUFFER = 64 * 1024 * 1024;
const DEFAULT_TIMEOUT_MS = 10 * 60 * 1000;

export const runConnector: RunPort = {
  run: (command, args, cwd, timeoutMs = DEFAULT_TIMEOUT_MS) => {
    const result = spawnSync(command, [...args], {
      cwd,
      encoding: 'utf8',
      maxBuffer: MAX_BUFFER,
      timeout: timeoutMs,
    });
    if (result.error) return { code: 127, stdout: '', stderr: result.error.message };
    return { code: result.status ?? 1, stdout: result.stdout, stderr: result.stderr };
  },
};
