import { printHelpIfRequested } from '../shared/skill-commons';

import { parseArgs, requireString } from './args';
import { normalizeComments, THREADS_QUERY, threadsFromGraphql } from './comments';
import { flattenPages, parseJsonStream } from './json-stream';
import type { Deps } from './ports';
import { parsePrUrl } from './urls';

const USAGE = 'pr-comments-list --pr-url <url>';

// Prints every PR comment (issue comments, review comments, review summaries) as one normalized array.
export const runPrCommentsList = async (argv: readonly string[], deps: Deps): Promise<number> => {
  if (
    printHelpIfRequested(
      argv,
      USAGE,
      deps.output,
      'pr-comments-list --pr-url https://github.com/acme/widgets/pull/7',
    )
  ) {
    return 0;
  }
  const { owner, repo, pr } = parsePrUrl(requireString(parseArgs(argv), 'pr-url', USAGE));
  const rest = async <T>(path: string): Promise<T[]> =>
    flattenPages<T>(await deps.gh.run(['api', '--paginate', `repos/${owner}/${repo}/${path}`]));
  const threads = threadsFromGraphql(
    parseJsonStream(
      await deps.gh.run([
        'api',
        'graphql',
        '--paginate',
        '-f',
        `query=${THREADS_QUERY}`,
        '-f',
        `owner=${owner}`,
        '-f',
        `repo=${repo}`,
        '-F',
        `pr=${pr}`,
      ]),
    ),
  );
  const records = normalizeComments({
    issueComments: await rest(`issues/${pr}/comments`),
    reviewComments: await rest(`pulls/${pr}/comments`),
    reviews: await rest(`pulls/${pr}/reviews`),
    threads,
  });
  deps.output.out(`${JSON.stringify(records, null, 2)}\n`);
  return 0;
};
