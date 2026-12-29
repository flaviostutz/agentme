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

// `--help` or `-h` as the first argument prints the usage and examples to stdout (agentme-edr-104).
export const printHelpIfRequested = (
  argv: readonly string[],
  usage: string,
  output: { out: (text: string) => void },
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

export const requireString = (parsed: ParsedArgs, name: string, usage: string): string => {
  const value = parsed[name];
  if (typeof value !== 'string') throw usageError(`Usage: ${usage}`);
  return value;
};
