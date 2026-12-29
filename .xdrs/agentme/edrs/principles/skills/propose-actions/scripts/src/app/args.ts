import { usageError } from '../shared/errors';

export type ArgSpec = {
  // Flags that take one value (the last one wins).
  values?: readonly string[];
  // Flags that take one value and may be repeated.
  lists?: readonly string[];
  // Flags without a value.
  flags?: readonly string[];
};

export type ParsedArgs = {
  values: Record<string, string>;
  lists: Record<string, string[]>;
  flags: Set<string>;
};

// Strict parser: an unknown flag, a missing value or a positional argument is a usage error.
export const parseArgs = (argv: readonly string[], spec: ArgSpec): ParsedArgs => {
  const parsed: ParsedArgs = { values: {}, lists: {}, flags: new Set() };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (!arg.startsWith('--')) throw usageError(`unexpected argument ${arg}`);
    const name = arg.slice(2);
    if (spec.flags?.includes(name)) {
      parsed.flags.add(name);
      continue;
    }
    const isList = spec.lists?.includes(name) ?? false;
    if (!isList && !(spec.values?.includes(name) ?? false)) {
      throw usageError(`unknown flag ${arg}`);
    }
    const value = argv[index + 1];
    if (value === undefined || value.startsWith('--')) throw usageError(`${arg} needs a value`);
    index += 1;
    if (isList) parsed.lists[name] = [...(parsed.lists[name] ?? []), value];
    else parsed.values[name] = value;
  }
  return parsed;
};

export const requireValue = (parsed: ParsedArgs, name: string): string => {
  const value = parsed.values[name];
  if (value === undefined) throw usageError(`--${name} is required`);
  return value;
};
