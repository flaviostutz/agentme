import { usageError } from '../shared/errors';

// Parses `--key value` and `--flag` pairs. Every key must be in `allowed`, so typos fail fast.
export const parseArgs = (
  argv: readonly string[],
  allowed: readonly string[],
  usage: string,
): Record<string, string> => {
  const out: Record<string, string> = {};
  for (let i = 0; i < argv.length; i += 1) {
    const key = argv[i];
    const name = key.replace(/^--/, '');
    if (!key.startsWith('--') || !allowed.includes(name)) {
      throw usageError(`unknown argument "${key}". Usage: ${usage}`);
    }
    const next = argv[i + 1];
    if (next === undefined || next.startsWith('--')) {
      out[name] = 'true';
    } else {
      out[name] = next;
      i += 1;
    }
  }
  return out;
};
