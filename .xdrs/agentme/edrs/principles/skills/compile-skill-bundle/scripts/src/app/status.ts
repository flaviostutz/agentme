import path from 'node:path';

import { usageError } from '../shared/errors';
import { sha256 } from '../shared/hash';

import { readBundling } from './bundling';
import { resolveSkillDir } from './plan';
import type { Deps } from './ports';

export type StatusResult = {
  bundleDir: string;
  compiledCommit: string;
  headCommit: string;
  // Sources whose content differs from the hash recorded at compile time.
  changedSources: readonly { source: string; target: string; reason: string }[];
  // Bundle files that differ from the hash recorded at compile time.
  tamperedTargets: readonly string[];
  // Files recorded in bundling.json that git reports as changed since the compiled commit.
  gitChanged: readonly string[];
  upToDate: boolean;
};

const git = (deps: Deps, repo: string, args: readonly string[]): string => {
  const result = deps.run.run('git', args, repo);
  return result.code === 0 ? result.stdout.trim() : '';
};

// Tells what to recompile or re-check, comparing bundling.json with the sources and the git history (agentme-edr-006 rule 08).
export const bundleStatus = (deps: Deps, skillInput: string, runDir: string): StatusResult => {
  const name = path.basename(resolveSkillDir(deps, skillInput));
  const bundleDir = path.join(runDir, name);
  const bundling = readBundling(deps, bundleDir);
  if (!bundling) throw usageError(`no bundle at ${bundleDir}: run compile first`);
  const repo = bundling.repositories[0];
  const changedSources = bundling.files.flatMap((file) => {
    const source = path.join(repo.path, file.source);
    if (deps.fs.kind(source) !== 'file')
      return [{ source: file.source, target: file.target, reason: 'deleted or moved' }];
    return sha256(deps.fs.readBytes(source)) === file.sha256
      ? []
      : [{ source: file.source, target: file.target, reason: 'content changed' }];
  });
  const tamperedTargets = [...bundling.files, ...bundling.generated]
    .filter((file) => {
      const target = path.join(bundleDir, file.target);
      return (
        deps.fs.kind(target) !== 'file' || sha256(deps.fs.readBytes(target)) !== file.targetSha256
      );
    })
    .map((file) => file.target);
  const headCommit = git(deps, repo.path, ['rev-parse', 'HEAD']);
  const recorded = new Set(bundling.files.map((file) => file.source));
  const gitChanged = git(deps, repo.path, ['diff', '--name-only', repo.commit])
    .split('\n')
    .filter((file) => recorded.has(file));
  return {
    bundleDir,
    compiledCommit: repo.commit,
    headCommit,
    changedSources,
    tamperedTargets,
    gitChanged,
    upToDate: changedSources.length === 0 && tamperedTargets.length === 0,
  };
};
