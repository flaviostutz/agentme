import { printHelpIfRequested } from '../shared/skill-commons';

import { parseArgs, requireString } from './args';
import type { Deps } from './ports';
import { parsePrUrl } from './urls';

const USAGE = 'pr-metadata-get --pr-url <url>';

const FIELDS =
  'number,title,body,state,url,baseRefName,headRefName,isCrossRepository,headRepositoryOwner,headRepository';

export const runPrMetadataGet = async (argv: readonly string[], deps: Deps): Promise<number> => {
  if (
    printHelpIfRequested(
      argv,
      USAGE,
      deps.output,
      'pr-metadata-get --pr-url https://github.com/acme/widgets/pull/7',
    )
  ) {
    return 0;
  }
  const { owner, repo, pr } = parsePrUrl(requireString(parseArgs(argv), 'pr-url', USAGE));
  const out = await deps.gh.run([
    'pr',
    'view',
    String(pr),
    '--repo',
    `${owner}/${repo}`,
    '--json',
    FIELDS,
  ]);
  deps.output.out(`${JSON.stringify(JSON.parse(out), null, 2)}\n`);
  return 0;
};
