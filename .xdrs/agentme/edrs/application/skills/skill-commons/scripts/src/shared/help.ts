// `--help` handling shared by the skill CLIs (agentme-edr-104): the flag is only honoured as the
// first argument, so a value such as `--body -h` is never mistaken for a help request.

export type HelpOutput = { out: (text: string) => void };

export const isHelpRequested = (argv: readonly string[]): boolean =>
  argv[0] === '--help' || argv[0] === '-h';

export const helpText = (usage: string, examples: readonly string[] = []): string => {
  const exampleLines =
    examples.length > 0 ? ['', 'Examples:', ...examples.map((e) => `  ${e}`)] : [];
  return [
    `Usage: ${usage}`,
    ...exampleLines,
    '',
    'Options:',
    '  -h, --help  Show this help.',
    '',
  ].join('\n');
};

// Prints the help to stdout and returns true when it was requested; call it before any other work.
export const printHelpIfRequested = (
  argv: readonly string[],
  usage: string,
  output: HelpOutput,
  ...examples: string[]
): boolean => {
  if (!isHelpRequested(argv)) return false;
  output.out(helpText(usage, examples));
  return true;
};
