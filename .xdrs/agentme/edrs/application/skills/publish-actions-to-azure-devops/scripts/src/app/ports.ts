import type { FileKind, StandardFile } from '../shared/skill-commons';

export type Output = { out: (text: string) => void; err: (text: string) => void };

// Local files only: this skill makes no request to Azure DevOps itself.
export type Files = {
  readText: (path: string) => Promise<string>;
  writeText: (path: string, text: string) => Promise<void>;
  readStandard: (path: string, kind: FileKind) => Promise<StandardFile>;
  writeStandard: (path: string, file: StandardFile) => Promise<void>;
};

export type Deps = { files: Files; output: Output; now: () => string; cwd: string };
