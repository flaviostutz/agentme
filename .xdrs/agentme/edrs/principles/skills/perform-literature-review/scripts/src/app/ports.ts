export type Output = {
  out: (text: string) => void;
  err: (text: string) => void;
};

export type FilesPort = {
  exists: (file: string) => boolean;
  read: (file: string) => string;
  write: (file: string, content: string | Uint8Array) => void;
  mkdirp: (dir: string) => void;
  remove: (file: string) => void;
};

export type Download = {
  status: number;
  contentType: string | undefined;
  // Undefined when the status is not 200 or the body exceeds the limit.
  bytes: Uint8Array | undefined;
  tooLarge: boolean;
};

// Credential-less https download with a size limit.
export type HttpPort = {
  download: (url: string, maxBytes: number) => Promise<Download>;
};

export type ProcessResult = { code: number; stdout: string; stderr: string };

// Runs a program with an argument array (never through a shell).
export type ProcessPort = {
  run: (bin: string, args: readonly string[], timeoutMs: number) => ProcessResult;
};

export type ClockPort = {
  // ISO date, YYYY-MM-DD.
  today: () => string;
};

export type Deps = {
  files: FilesPort;
  http: HttpPort;
  proc: ProcessPort;
  clock: ClockPort;
  output: Output;
  env: Record<string, string | undefined>;
};
