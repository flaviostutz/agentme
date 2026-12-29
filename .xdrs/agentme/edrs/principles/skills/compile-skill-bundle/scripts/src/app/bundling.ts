import path from 'node:path';

import { BUNDLING_FILE, BUNDLING_SCHEMA, COMPILER_VERSION, TOOL_NAME } from '../shared/constants';
import { usageError } from '../shared/errors';

import type { BinaryDep } from './binary-deps';
import type { AppliedEdit } from './edits';
import type { NodeManifest, PyManifest } from './manifests';
import type { Plan } from './plan';
import type { Deps } from './ports';

export type BundledFile = {
  target: string;
  source: string;
  role: string;
  owner: string;
  // SHA-256 of the source file; the compiled file reverts to exactly this content.
  sha256: string;
  targetSha256: string;
  lastCommit: string | null;
  edits: readonly AppliedEdit[];
};

export type GeneratedFile = {
  target: string;
  from: readonly string[];
  targetSha256: string;
  comment: string;
};

export type Bundling = {
  schema: number;
  compiler: { name: string; version: string };
  compiledAt: string;
  skill: { name: string; version: string; path: string };
  repositories: readonly { path: string; remote: string | null; commit: string; dirty: boolean }[];
  skills: readonly { name: string; version: string; path: string; role: string }[];
  files: readonly BundledFile[];
  generated: readonly GeneratedFile[];
  excluded: readonly { source: string; owner: string; reason: string }[];
  externalReferences: readonly { from: string; text: string; href: string }[];
  preflight: { binaries: readonly BinaryDep[]; typescript: boolean; python: boolean };
  manifests: { node: NodeManifest | null; python: PyManifest | null };
  warnings: readonly string[];
};

const git = (deps: Deps, repoRoot: string, args: readonly string[]): string => {
  const result = deps.run.run('git', args, repoRoot);
  return result.code === 0 ? result.stdout.trim() : '';
};

const withoutCredentials = (remote: string): string => remote.replace(/\/\/[^@/\s]+@/, '//');

export const readBundling = (deps: Deps, bundleDir: string): Bundling | undefined => {
  const file = path.join(bundleDir, BUNDLING_FILE);
  if (deps.fs.kind(file) !== 'file') return undefined;
  const parsed = JSON.parse(deps.fs.readText(file)) as Bundling;
  if (parsed.schema !== BUNDLING_SCHEMA)
    throw usageError(
      `${file} has bundling schema ${String(parsed.schema)}, expected ${BUNDLING_SCHEMA}: delete ${bundleDir} and compile again from scratch (older bundles are not migrated)`,
    );
  return parsed;
};

export const buildBundling = (
  deps: Deps,
  plan: Plan,
  generated: readonly GeneratedFile[],
  targetHashes: ReadonlyMap<string, string>,
): Bundling => {
  const commit = git(deps, plan.repoRoot, ['rev-parse', 'HEAD']);
  const remote = git(deps, plan.repoRoot, ['config', '--get', 'remote.origin.url']);
  const sources = plan.files.map((file) => file.sourceRel);
  const dirty = git(deps, plan.repoRoot, ['status', '--porcelain', '--', ...sources]) !== '';
  return {
    schema: BUNDLING_SCHEMA,
    compiler: { name: TOOL_NAME, version: COMPILER_VERSION },
    compiledAt: deps.now().toISOString(),
    skill: {
      name: plan.primary.name,
      version: plan.primary.version,
      path: path.relative(plan.repoRoot, plan.primary.dir),
    },
    repositories: [
      {
        path: plan.repoRoot,
        remote: remote === '' ? null : withoutCredentials(remote),
        commit,
        dirty,
      },
    ],
    skills: plan.skills.map((skill) => ({
      name: skill.name,
      version: skill.version,
      path: path.relative(plan.repoRoot, skill.dir),
      role: skill.role,
    })),
    files: plan.files.map((file) => ({
      target: file.target,
      source: file.sourceRel,
      role: file.role,
      owner: file.owner,
      sha256: file.sourceSha,
      targetSha256: targetHashes.get(file.target) ?? '',
      lastCommit:
        git(deps, plan.repoRoot, ['log', '-1', '--format=%H', '--', file.sourceRel]) || null,
      edits: file.edits,
    })),
    generated,
    excluded: plan.excluded,
    externalReferences: plan.external,
    preflight: {
      binaries: plan.binaryDeps,
      typescript: plan.node !== undefined,
      python: plan.python !== undefined,
    },
    manifests: { node: plan.node ?? null, python: plan.python ?? null },
    warnings: plan.warnings,
  };
};
