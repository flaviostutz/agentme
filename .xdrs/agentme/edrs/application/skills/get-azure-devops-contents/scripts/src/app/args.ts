import { usageError } from '../shared/errors';

export type ParsedArgs = Record<string, string | true>;

// Parses `--flag value` and bare `--flag` pairs; anything else is a usage error.
export const parseArgs = (argv: readonly string[]): ParsedArgs => {
  const parsed: ParsedArgs = {};
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index] ?? '';
    if (!arg.startsWith('--')) throw usageError(`unexpected argument: ${arg}`);
    const next = argv[index + 1];
    if (next === undefined || next.startsWith('--')) {
      parsed[arg.slice(2)] = true;
    } else {
      parsed[arg.slice(2)] = next;
      index += 1;
    }
  }
  return parsed;
};

export const requireString = (parsed: ParsedArgs, name: string, usage: string): string => {
  const value = parsed[name];
  if (typeof value !== 'string') throw usageError(`Usage: ${usage}`);
  return value;
};

export const optionalString = (parsed: ParsedArgs, name: string): string | undefined => {
  const value = parsed[name];
  if (value === undefined) return undefined;
  if (typeof value !== 'string') throw usageError(`--${name} needs a value`);
  return value;
};

// Integer flag with inclusive bounds; absent flags give the fallback.
export const intOption = (
  parsed: ParsedArgs,
  name: string,
  bounds: { min: number; max: number; fallback: number },
): number => {
  const raw = optionalString(parsed, name);
  if (raw === undefined) return bounds.fallback;
  const value = Number(raw);
  if (!/^\d+$/.test(raw) || value < bounds.min || value > bounds.max) {
    throw usageError(`--${name} must be an integer from ${bounds.min} to ${bounds.max}`);
  }
  return value;
};

export const enumOption = <T extends string>(
  parsed: ParsedArgs,
  name: string,
  allowed: readonly T[],
): T | undefined => {
  const raw = optionalString(parsed, name);
  if (raw === undefined) return undefined;
  const found = allowed.find((item) => item === raw);
  if (found === undefined) throw usageError(`--${name} must be one of: ${allowed.join(', ')}`);
  return found;
};
