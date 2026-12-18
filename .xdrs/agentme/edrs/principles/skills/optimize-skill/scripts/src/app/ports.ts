// Ports injected by the CLI adapters; tests replace them with in-memory fakes.
export type Fs = {
  readonly readText: (path: string) => Promise<string>;
  readonly lines: (path: string) => AsyncIterable<string>;
  readonly exists: (path: string) => Promise<boolean>;
  // Relative file paths under dir (recursive), ignoring node_modules, .cache and dist.
  readonly listFiles: (dir: string) => Promise<readonly string[]>;
  // Newest *.jsonl directly inside dir, or undefined when none.
  readonly newestJsonl: (dir: string) => Promise<string | undefined>;
  // Newest file called fileName inside a direct subfolder of dir, or undefined when none.
  readonly newestNamed: (dir: string, fileName: string) => Promise<string | undefined>;
};

export type Output = {
  readonly out: (text: string) => void;
  readonly err: (text: string) => void;
};

export type Deps = {
  readonly fs: Fs;
  readonly output: Output;
  readonly cwd: string;
  readonly home: string;
};
