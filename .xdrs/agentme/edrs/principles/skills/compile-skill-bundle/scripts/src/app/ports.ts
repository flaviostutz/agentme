export type Output = {
  out: (text: string) => void;
  err: (text: string) => void;
};

export type PathKind = 'file' | 'dir' | 'symlink' | 'missing';

// Outbound connector to the file system; every path is absolute.
export type FsPort = {
  readText: (file: string) => string;
  readBytes: (file: string) => Uint8Array;
  kind: (path: string) => PathKind;
  // Resolves symlinks of a directory so it compares equal to `git rev-parse --show-toplevel`.
  real: (path: string) => string;
  // Recursive listing of files and symlinks, sorted, without the ignored directories.
  listFiles: (dir: string) => readonly string[];
  writeFile: (file: string, data: string | Uint8Array) => void;
  mkdirp: (dir: string) => void;
  remove: (path: string) => void;
  tempDir: (prefix: string) => string;
};

export type RunResult = { code: number; stdout: string; stderr: string };

// Outbound connector to child processes (git, npm, zip, unzip, python, tsx); never throws.
export type RunPort = {
  run: (command: string, args: readonly string[], cwd: string, timeoutMs?: number) => RunResult;
};

export type Deps = {
  fs: FsPort;
  run: RunPort;
  output: Output;
  now: () => Date;
  // Folder the run folder `.tmp/compile-skill-bundle/` is created in.
  cwd: string;
};
