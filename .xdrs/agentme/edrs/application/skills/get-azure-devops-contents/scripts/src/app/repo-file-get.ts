import path from 'node:path';

import { MAX_REPO_FILE_BYTES } from '../shared/constants';
import { ExitError, usageError } from '../shared/errors';
import { printHelpIfRequested } from '../shared/skill-commons';

import { optionalString, parseArgs, requireString } from './args';
import { errorText } from './pipelines';
import type { Deps } from './ports';
import { restArgs } from './rest';
import { parseRepoUrl, type RepoRef } from './urls';

const USAGE = 'repo-file-get --repo-url <url> --path <repo-file-path> [--ref <branch|tag|sha>]';
const FILE_ROOT = '.tmp/get-azure-devops-contents';

type RefType = 'branch' | 'tag' | 'commit';

const repoPath = (raw: string): string => {
  const parts = raw.split('/').filter((part) => part !== '' && part !== '.');
  if (parts.length === 0 || parts.includes('..')) {
    throw usageError('--path must be a file path inside the repository, without ".."');
  }
  return parts.join('/');
};

const itemUri = (ref: RepoRef, file: string, version?: Version): string => {
  const query = [
    `path=${encodeURIComponent(`/${file}`)}`,
    'download=true',
    ...(version === undefined
      ? []
      : [
          `versionDescriptor.version=${encodeURIComponent(version.name)}`,
          `versionDescriptor.versionType=${version.type}`,
        ]),
  ];
  return `${ref.apiBase}/git/repositories/${ref.repo}/items?${query.join('&')}`;
};

type Version = { name: string; type: RefType } | undefined;

const COMMIT = /^[0-9a-f]{40}$/i;

const versionsFor = (name: string | undefined): Version[] => {
  if (name === undefined) return [undefined];
  if (COMMIT.test(name)) return [{ name, type: 'commit' }];
  return [
    { name, type: 'branch' },
    { name, type: 'tag' },
  ];
};

// Downloads one repository file into the run folder; --ref is a 40-hex commit, else a branch is tried, then a tag.
export const runRepoFileGet = async (argv: readonly string[], deps: Deps): Promise<number> => {
  if (
    printHelpIfRequested(
      argv,
      USAGE,
      deps.output,
      'repo-file-get --repo-url https://dev.azure.com/contoso/Widgets/_git/widgets-api --path /README.md --ref main',
    )
  )
    return 0;
  const parsed = parseArgs(argv);
  const ref = parseRepoUrl(requireString(parsed, 'repo-url', USAGE));
  const file = repoPath(requireString(parsed, 'path', USAGE));
  const name = optionalString(parsed, 'ref');
  const dir = `${FILE_ROOT}/${ref.org}-${ref.projectName}-${decodeURIComponent(ref.repo)}`;
  const target = path.posix.join(dir, file);
  deps.files.mkdirp(path.posix.dirname(target));
  const candidates = versionsFor(name);
  let lastError = 'no attempt made';
  for (const version of candidates) {
    try {
      await deps.az.run([
        ...restArgs('GET', itemUri(ref, file, version), '7.1'),
        '--output-file',
        target,
      ]);
    } catch (error) {
      lastError = errorText(error);
      deps.files.remove(target);
      continue;
    }
    const size = deps.files.size(target);
    if (size === undefined) throw new ExitError(1, 'download produced no file');
    if (size > MAX_REPO_FILE_BYTES) {
      deps.files.remove(target);
      throw new ExitError(1, 'file is larger than 10 MB');
    }
    deps.output.out(
      `${JSON.stringify({ org: ref.org, project: ref.projectName, repo: decodeURIComponent(ref.repo), path: file, ref: name ?? null, refType: version?.type ?? 'default-branch', file: target, bytes: size }, null, 2)}\n`,
    );
    return 0;
  }
  throw new ExitError(
    1,
    `file not readable in ${decodeURIComponent(ref.repo)}: ${file}${name === undefined ? '' : ` at ${name}`} (${lastError})`,
  );
};
