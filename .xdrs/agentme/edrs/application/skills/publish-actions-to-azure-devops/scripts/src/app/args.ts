import { usageError } from '../shared/errors';

export type FlagKind = 'value' | 'list';

export type Args = {
  value: (name: string) => string | undefined;
  list: (name: string) => string[];
  required: (name: string) => string;
};

// Strict parser: a flag outside `spec`, a missing value or a stray argument is a usage error.
// `list` flags may repeat and take comma-separated values.
export const parseArgs = (
  argv: readonly string[],
  spec: Record<string, FlagKind>,
  usage: string,
): Args => {
  const found = new Map<string, string[]>();
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index] ?? '';
    const name = arg.startsWith('--') ? arg.slice(2) : '';
    if (spec[name] === undefined) {
      throw usageError(`unknown or unexpected argument: ${arg}\nUsage: ${usage}`);
    }
    const next = argv[index + 1];
    if (next === undefined || next.startsWith('--')) {
      throw usageError(`--${name} needs a value\nUsage: ${usage}`);
    }
    index += 1;
    found.set(name, [...(found.get(name) ?? []), next]);
  }
  const value = (name: string): string | undefined => found.get(name)?.at(-1);
  return {
    value,
    list: (name) =>
      (found.get(name) ?? [])
        .flatMap((item) => item.split(','))
        .map((item) => item.trim())
        .filter((item) => item !== ''),
    required: (name): string => {
      const text = value(name);
      if (text === undefined) throw usageError(`--${name} is required\nUsage: ${usage}`);
      return text;
    },
  };
};
