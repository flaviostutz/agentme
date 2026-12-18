// Reusable in-memory world for tests (agentme-edr-126 rule 10).
import type { Deps } from './ports';
import type { Call, Trace, Turn } from './trace';

export const call = (tool: string, over: Partial<Call> = {}): Call => ({
  tool,
  argKeys: ['x'],
  argHash: `${tool}-h`,
  resultChars: 10,
  error: false,
  empty: false,
  touched: [],
  ...over,
});

export const turn = (index: number, calls: readonly Call[], over: Partial<Turn> = {}): Turn => ({
  index,
  startMs: index * 1000,
  sidechain: false,
  inTokens: 100 + index,
  outTokens: 10,
  calls,
  ...over,
});

export const trace = (turns: readonly Turn[], activations: Trace['activations'] = []): Trace => ({
  schemaVersion: 1,
  harness: 'test',
  malformedLines: 0,
  activations,
  turns,
});

export type World = { readonly deps: Deps; readonly stdout: string[]; readonly stderr: string[] };

export const world = (files: Record<string, string>, over: Partial<Deps> = {}): World => {
  const stdout: string[] = [];
  const stderr: string[] = [];
  const deps: Deps = {
    cwd: '/work/my.proj',
    home: '/home/u',
    output: { out: (t) => void stdout.push(t), err: (t) => void stderr.push(t) },
    fs: {
      readText: async (p) => {
        const text = files[p];
        if (text === undefined) {
          throw new Error(`ENOENT ${p}`);
        }
        return text;
      },
      lines: async function* (p) {
        yield* (files[p] ?? '').split('\n');
      },
      exists: async (p) => p in files || Object.keys(files).some((k) => k.startsWith(`${p}/`)),
      listFiles: async (dir) =>
        Object.keys(files)
          .filter((k) => k.startsWith(`${dir}/`))
          .map((k) => k.slice(dir.length + 1)),
      newestJsonl: async (dir) =>
        Object.keys(files).findLast((k) => k.startsWith(`${dir}/`) && k.endsWith('.jsonl')),
      newestNamed: async (dir, fileName) =>
        Object.keys(files).findLast(
          (k) =>
            k.startsWith(`${dir}/`) &&
            k.endsWith(`/${fileName}`) &&
            k.split('/').length === dir.split('/').length + 2,
        ),
    },
    ...over,
  };
  return { deps, stdout, stderr };
};
