// Reusable fakes: a port set that answers with the recorded SkillSpector JSON.
import { promises as fs } from 'node:fs';
import path from 'node:path';

import type { CleanCopy } from '../adapters/connectors/local-fs/clean-copy';
import type { RunResult, ScanRequest } from '../adapters/connectors/uvx/skillspector';

import type { Ports } from './scan-skill';

export const FIXTURES = path.join(__dirname, 'fixtures');

export const fixture = async (name: string): Promise<string> =>
  fs.readFile(path.join(FIXTURES, name), 'utf8');

export type FakePorts = Ports & { readonly requests: Parameters<Ports['scan']>[0][] };

// `answers` maps a skill folder name to the raw JSON written for it; a missing name writes nothing.
export const fakePorts = (
  answers: Readonly<Record<string, string>>,
  files: Readonly<Record<string, string>> = {},
): FakePorts => {
  const written = new Map<string, string>();
  const requests: Parameters<Ports['scan']>[0][] = [];
  return {
    requests,
    copySkill: async (dir: string): Promise<CleanCopy> => ({ dir, links: [] }),
    removeCopy: async (): Promise<void> => {
      await Promise.resolve();
    },
    scan: async (request: ScanRequest): Promise<RunResult> => {
      requests.push(request);
      const answer = answers[path.basename(request.skillDir)];
      if (answer === undefined) return { code: 3, stderr: 'boom\nline two' };
      written.set(request.outputFile, answer);
      // The raw file only lands on disk when its folder is writable; tests read it from memory.
      await fs
        .mkdir(path.dirname(request.outputFile), { recursive: true })
        .then(async () => fs.writeFile(request.outputFile, answer))
        .catch(() => false);
      return { code: 1, stderr: '' };
    },
    readText: async (file) => written.get(file) ?? files[file],
  };
};
