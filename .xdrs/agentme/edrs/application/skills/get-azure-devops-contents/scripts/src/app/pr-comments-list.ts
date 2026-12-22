import { printHelpIfRequested } from '../shared/skill-commons';

import { parseArgs, requireString } from './args';
import type { Deps } from './ports';
import { normalizeThreads, type Thread } from './pr';
import { restGet } from './rest';
import { parsePrUrl } from './urls';

const USAGE = 'pr-comments-list --pr-url <url>';

// Prints every human PR thread comment as one normalized JSON array.
export const runPrCommentsList = async (argv: readonly string[], deps: Deps): Promise<number> => {
  if (
    printHelpIfRequested(
      argv,
      USAGE,
      deps.output,
      'pr-comments-list --pr-url https://dev.azure.com/contoso/Widgets/_git/widgets-api/pullrequest/1029',
    )
  )
    return 0;
  const { apiBase, webUrl } = parsePrUrl(requireString(parseArgs(argv), 'pr-url', USAGE));
  const page = await restGet<{ value?: Thread[] }>(deps.az, `${apiBase}/threads`);
  const threads = page.value ?? [];
  deps.output.out(`${JSON.stringify(normalizeThreads(threads, webUrl), null, 2)}\n`);
  return 0;
};
