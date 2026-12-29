import path from 'node:path';

import { SKILL_FILE } from '../shared/constants';

import type { FsPort } from './ports';

// Source file names that are never shipped (agentme-edr-006 rule 06), tested against the path relative to the owner folder.
const EXCLUDED_PATTERNS: readonly { test: RegExp; reason: string }[] = [
  { test: /(^|\/)[^/]+\.(test|spec)\.[cm]?[jt]sx?$/, reason: 'test file' },
  { test: /(^|\/)(test_[^/]+|[^/]+_test)\.py$/, reason: 'test file' },
  { test: /(^|\/)tests\//, reason: 'test file' },
  { test: /(^|\/)[^/]+_mock\.[jt]s$/, reason: 'test mock' },
  { test: /(^|\/)SKILL\.test\.md$/, reason: 'skill test scenarios' },
  { test: /^Makefile$|(^|\/)Makefile$|\.mk$/, reason: 'build file' },
  { test: /(^|\/)README\.md$/, reason: 'developer documentation' },
  {
    test: /(^|\/)(eslint\.config\.[cm]?js|\.eslintrc[^/]*|jest\.config\.[cm]?[jt]s|tsconfig[^/]*\.json|\.prettierrc[^/]*|\.gitignore|\.mise\.toml)$/,
    reason: 'lint or compiler configuration',
  },
  {
    test: /(^|\/)(pnpm-lock\.yaml|package-lock\.json|uv\.lock|yarn\.lock)$/,
    reason: 'lock file replaced by the merged manifest',
  },
  {
    test: /(^|\/)(package\.json|pyproject\.toml)$/,
    reason: 'manifest merged into the bundle manifest',
  },
  { test: /(^|\/)__init__\.py$/, reason: 'python package marker, modules are flattened' },
];

const SECRET_PATTERN =
  /(^|\/)(\.env[^/]*|[^/]+\.(pem|key|p12|pfx)|id_(rsa|dsa|ecdsa|ed25519)|\.npmrc|\.netrc|credentials[^/]*\.json)$/;

export const exclusionReason = (relative: string): string | undefined =>
  EXCLUDED_PATTERNS.find((pattern) => pattern.test.test(relative))?.reason;

export const isSecretLike = (relative: string): boolean => SECRET_PATTERN.test(relative);

// The owner is the nearest ancestor folder with a SKILL.md, otherwise the top-level folder below the repository root.
export const ownerOf = (
  fs: FsPort,
  repoRoot: string,
  file: string,
): { root: string; name: string } => {
  const walk = (dir: string): string | undefined => {
    if (dir.length <= repoRoot.length || !dir.startsWith(repoRoot)) return undefined;
    return fs.kind(path.join(dir, SKILL_FILE)) === 'file' ? dir : walk(path.dirname(dir));
  };
  const skillRoot = walk(path.dirname(file));
  if (skillRoot) return { root: skillRoot, name: path.basename(skillRoot) };
  const top = path.relative(repoRoot, file).split(path.sep)[0] ?? '';
  const root = path.join(repoRoot, top);
  return top === path.basename(file) ? { root: repoRoot, name: '' } : { root, name: top };
};

const flatten = (relative: string): string =>
  relative
    .split('/')
    .map((part, index) => (index === 0 ? part.replace(/^\./, '') : part))
    .join('_');

// Flat file name: `<owner>_<path>` for everything except the primary skill, which keeps bare names.
export const flatName = (
  owner: string,
  relative: string,
  primary: boolean,
  python: boolean,
): string => {
  const prefix = primary || owner === '' ? '' : `${python ? owner.replaceAll('-', '_') : owner}_`;
  const flat = `${prefix}${flatten(relative.split(path.sep).join('/'))}`;
  return python ? flat.replaceAll('-', '_') : flat;
};

// The `.xdrs/...` policy path becomes `xdrs_...`: leading dot dropped, separators flattened.
export const policyFlatName = (repoRelative: string): string =>
  flatten(repoRelative.split(path.sep).join('/'));
