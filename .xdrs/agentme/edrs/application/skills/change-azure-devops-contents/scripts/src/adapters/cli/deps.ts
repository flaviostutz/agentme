import type { Deps } from '../../app/ports';
import { ExitError, usageError } from '../../shared/errors';
import { createThrottle, extractMaxRps } from '../../shared/skill-commons';
import { createAz } from '../connectors/az/az';
import { bodyFileConnector } from '../connectors/body-file/body-file';
import { inputConnector } from '../connectors/input/input';
import { createPandoc } from '../connectors/pandoc/pandoc';

export const defaultDeps = (): Deps => {
  const throttle = createThrottle();
  return {
    throttle,
    az: createAz(process.env, throttle),
    input: inputConnector,
    bodyFile: bodyFileConnector,
    markdown: createPandoc(process.env),
    output: {
      out: (text) => process.stdout.write(text),
      err: (text) => process.stderr.write(text),
    },
  };
};

const failureText = (error: unknown): string => {
  const { stderr } = error as { stderr?: string };
  return String(stderr ?? (error as Error).message).trim();
};

// Runs one command; usage errors exit 2 and every other failure exits 1.
export const runCli = async (
  command: (argv: readonly string[], deps: Deps) => number | Promise<number>,
  argv: readonly string[],
  deps: Deps,
): Promise<number> => {
  try {
    // --max-rps is only passed when the user asked for a faster rate in this task (agentme-edr-129).
    const { maxRps, rest } = extractMaxRps(argv, usageError);
    if (maxRps !== undefined) deps.throttle.setMaxRps(maxRps);
    return await command(rest, deps);
  } catch (error) {
    deps.output.err(`Error: ${failureText(error)}\n`);
    return error instanceof ExitError ? error.code : 1;
  }
};
