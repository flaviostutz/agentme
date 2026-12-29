import { usageError } from '../shared/errors';

// `--help` or `-h` as the first argument prints the usage and examples to stdout (agentme-edr-104).
export const printHelpIfRequested = (
  argv: readonly string[],
  usage: string,
  output: { readonly out: (text: string) => void },
  ...examples: string[]
): boolean => {
  if (argv[0] !== '--help' && argv[0] !== '-h') return false;
  const exampleLines =
    examples.length > 0 ? ['', 'Examples:', ...examples.map((e) => `  ${e}`)] : [];
  output.out(
    `${[`Usage: ${usage}`, ...exampleLines, '', 'Options:', '  -h, --help  Show this help.'].join('\n')}\n`,
  );
  return true;
};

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
