import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { IGNORED_DIRS } from '../../shared/constants';
import type { FsPort, PathKind } from '../../app/ports';

const kind = (target: string): PathKind => {
  try {
    const stat = fs.lstatSync(target);
    if (stat.isSymbolicLink()) return 'symlink';
    return stat.isDirectory() ? 'dir' : 'file';
  } catch {
    return 'missing';
  }
};

const listFiles = (dir: string): readonly string[] =>
  fs
    .readdirSync(dir, { withFileTypes: true })
    .filter((entry) => !(entry.isDirectory() && IGNORED_DIRS.includes(entry.name)))
    .flatMap((entry) => {
      const full = path.join(dir, entry.name);
      return entry.isDirectory() ? listFiles(full) : [full];
    })
    .sort();

export const fsConnector: FsPort = {
  readText: (file) => fs.readFileSync(file, 'utf8'),
  readBytes: (file) => fs.readFileSync(file),
  kind,
  real: (target) => fs.realpathSync(target),
  listFiles,
  writeFile: (file, data) => {
    fs.writeFileSync(file, data);
  },
  mkdirp: (dir) => {
    fs.mkdirSync(dir, { recursive: true });
  },
  remove: (target) => {
    fs.rmSync(target, { recursive: true, force: true });
  },
  tempDir: (prefix) => fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), prefix)),
};
