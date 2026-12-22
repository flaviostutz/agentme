import { MIN_COMMIT_PREFIX, TAGS_PAGE_SIZE } from '../shared/constants';
import { usageError } from '../shared/errors';
import { printHelpIfRequested } from '../shared/skill-commons';

import { optionalString, parseArgs, requireString } from './args';
import type { Deps } from './ports';
import { parseRepoUrl, type RepoRef } from './urls';

const USAGE = 'tags-list --repo-url <url> [--prefix <tag-prefix>] [--commit <sha>]';
const MAX_PAGES = 50;

type RefItem = { name: string; objectId: string; peeledObjectId?: string };
type RefsPage = { value?: RefItem[]; continuation_token?: string };

// `az rest` hides the next-page header of the refs API, `az devops invoke` returns it in the body.
const pageArgs = (ref: RepoRef, prefix: string, token: string | undefined): string[] => [
  'devops',
  'invoke',
  '--area',
  'git',
  '--resource',
  'refs',
  '--org',
  ref.orgUrl,
  '--route-parameters',
  `project=${ref.projectName}`,
  `repositoryId=${decodeURIComponent(ref.repo)}`,
  '--query-parameters',
  `filter=tags/${prefix}`,
  'peelTags=true',
  `$top=${TAGS_PAGE_SIZE}`,
  ...(token === undefined ? [] : [`continuationToken=${token}`]),
  '--api-version',
  '7.1',
  '--http-method',
  'get',
  '--output',
  'json',
];

const commitFilter = (raw: string | undefined): string | undefined => {
  if (raw === undefined) return undefined;
  if (!new RegExp(`^[0-9a-f]{${MIN_COMMIT_PREFIX},40}$`, 'i').test(raw)) {
    throw usageError(`--commit must be ${MIN_COMMIT_PREFIX} to 40 hexadecimal characters`);
  }
  return raw.toLowerCase();
};

// Lists Git tags of a repository, optionally only those pointing at a commit (annotated tags are peeled).
export const runTagsList = async (argv: readonly string[], deps: Deps): Promise<number> => {
  if (
    printHelpIfRequested(
      argv,
      USAGE,
      deps.output,
      'tags-list --repo-url https://dev.azure.com/contoso/Widgets/_git/widgets-api --prefix v1.',
    )
  )
    return 0;
  const parsed = parseArgs(argv);
  const ref = parseRepoUrl(requireString(parsed, 'repo-url', USAGE));
  const prefix = (optionalString(parsed, 'prefix') ?? '').replace(/^(refs\/)?(tags\/)?/, '');
  const commit = commitFilter(optionalString(parsed, 'commit'));
  if (prefix === '' && commit === undefined) {
    throw usageError('pass --prefix or --commit, a full tag listing is too large to read');
  }
  const tags: { name: string; objectId: string; commit: string; annotated: boolean }[] = [];
  let token: string | undefined;
  let pages = 0;
  do {
    const page = JSON.parse(await deps.az.run(pageArgs(ref, prefix, token))) as RefsPage;
    pages += 1;
    for (const item of page.value ?? []) {
      const target = item.peeledObjectId ?? item.objectId;
      if (commit === undefined || target.toLowerCase().startsWith(commit)) {
        tags.push({
          name: item.name.replace(/^refs\/tags\//, ''),
          objectId: item.objectId,
          commit: target,
          annotated: item.peeledObjectId !== undefined,
        });
      }
    }
    token = page.continuation_token || undefined;
  } while (token !== undefined && pages < MAX_PAGES);
  deps.output.out(
    `${JSON.stringify(
      {
        org: ref.org,
        project: ref.projectName,
        repo: decodeURIComponent(ref.repo),
        prefix: prefix || null,
        commit: commit ?? null,
        pages,
        truncated: token !== undefined,
        count: tags.length,
        tags,
      },
      null,
      2,
    )}\n`,
  );
  return 0;
};
