import type { StandardFile } from '../shared/skill-commons';

// Everything the commands read or write goes through this port (agentme-edr-126 rule 09).
export type Store = {
  readText: (path: string) => Promise<string>;
  writeText: (path: string, text: string) => Promise<void>;
  exists: (path: string) => Promise<boolean>;
  isDirectory: (path: string) => Promise<boolean>;
  // Names of the sub-folders of a folder; empty when the folder does not exist.
  listFolders: (path: string) => Promise<string[]>;
  // Validating readers and writers of the standard files (halt on another schema_version).
  readStandard: (path: string, kind: 'findings' | 'actions') => Promise<StandardFile>;
  writeStandard: (path: string, file: StandardFile) => Promise<void>;
};

export type Deps = {
  store: Store;
  cwd: string;
  now: () => Date;
  out: (text: string) => void;
  err: (text: string) => void;
};

export type Command = (argv: readonly string[], deps: Deps) => Promise<number>;
