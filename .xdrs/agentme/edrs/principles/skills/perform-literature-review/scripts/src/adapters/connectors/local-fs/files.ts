import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';

import type { FilesPort } from '../../../app/ports';

export const filesConnector: FilesPort = {
  exists: (file) => existsSync(file),
  read: (file) => readFileSync(file, 'utf8'),
  write: (file, content) => {
    writeFileSync(file, content);
  },
  mkdirp: (dir) => {
    mkdirSync(dir, { recursive: true });
  },
  remove: (file) => {
    rmSync(file, { force: true });
  },
};
