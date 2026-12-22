import { printHelpIfRequested } from '../shared/skill-commons';

import { parseArgs, requireString } from './args';
import type { Deps } from './ports';
import { type PrDetails, pickPrMetadata } from './pr';
import { parsePrUrl } from './urls';

const USAGE = 'pr-metadata-get --pr-url <url>';

// Prints Azure DevOps PR metadata as JSON.
export const runPrMetadataGet = async (argv: readonly string[], deps: Deps): Promise<number> => {
  if (
    printHelpIfRequested(
      argv,
      USAGE,
      deps.output,
      'pr-metadata-get --pr-url https://dev.azure.com/contoso/Widgets/_git/widgets-api/pullrequest/1029',
    )
  )
    return 0;
  const { pr, orgUrl, webUrl } = parsePrUrl(requireString(parseArgs(argv), 'pr-url', USAGE));
  const raw = JSON.parse(
    await deps.az.run([
      'repos',
      'pr',
      'show',
      '--id',
      String(pr),
      '--organization',
      orgUrl,
      '--output',
      'json',
    ]),
  ) as PrDetails;
  deps.output.out(`${JSON.stringify(pickPrMetadata(raw, webUrl), null, 2)}\n`);
  return 0;
};
