import { promises as fs } from 'node:fs';
import nodePath from 'node:path';

import type { Files } from '../../../app/ports';
import { readStandardFile, writeStandardFile } from '../../../shared/skill-commons';

export const filesConnector: Files = {
  readText: async (path) => fs.readFile(path, 'utf8'),
  writeText: async (path, text) => {
    await fs.mkdir(nodePath.dirname(path), { recursive: true });
    await fs.writeFile(path, text, 'utf8');
  },
  readStandard: async (path, kind) => readStandardFile(path, kind),
  writeStandard: async (path, file) => writeStandardFile(path, file),
};
