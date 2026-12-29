import path from 'node:path';

import { SKILL_FILE } from '../shared/constants';

import type { BinaryDep } from './binary-deps';
import type { Edit } from './edits';
import { exclusionReason, flatName, isSecretLike, ownerOf, policyFlatName } from './naming';
import type { Deps } from './ports';
import type { SourcePreflight } from './preflight';

export type Role = 'primary' | 'skill-dep' | 'script-dep' | 'policy';
export type FileKind = 'skill' | 'markdown' | 'typescript' | 'python' | 'asset';

export type SkillInfo = {
  dir: string;
  name: string;
  version: string;
  role: 'primary' | 'skill-dep';
  binaryDeps: readonly BinaryDep[];
  skillDeps: readonly string[];
  scriptDeps: readonly string[];
  // Absolute paths of the deps-res entries (_core-adr-policy-025 rule 04).
  resDeps: readonly string[];
  // The Pre-flight step of its SKILL.md, replaced in the bundle.
  preflight: SourcePreflight | undefined;
};

// A file chosen for the bundle whose text edits are still being collected.
export type Pending = {
  source: string;
  target: string;
  role: Role;
  owner: string;
  ownerRoot: string;
  kind: FileKind;
  text: string | undefined;
  edits: Edit[];
};

export type Exclusion = { source: string; owner: string; reason: string };
export type ExternalRef = { from: string; text: string; href: string };

export type Ctx = {
  deps: Deps;
  repoRoot: string;
  primary: SkillInfo;
  skills: readonly SkillInfo[];
  pending: Map<string, Pending>;
  targets: Map<string, string>;
  // Files whose text still has to be scanned.
  queue: string[];
  excluded: Map<string, Exclusion>;
  blockers: string[];
  warnings: string[];
  external: ExternalRef[];
  // Makefile targets named in prose: inlined ones need no make, unresolved ones keep it (agentme-edr-006 rule 13).
  make: { inlined: number; unresolved: number; usedMise: boolean };
};

const TS_EXTENSIONS = new Set(['.ts', '.tsx', '.js', '.mjs', '.cjs']);

export const kindOf = (file: string): FileKind => {
  const base = path.basename(file);
  const extension = path.extname(file);
  if (base === SKILL_FILE) return 'skill';
  if (extension === '.md') return 'markdown';
  if (TS_EXTENSIONS.has(extension)) return 'typescript';
  return extension === '.py' ? 'python' : 'asset';
};

export const rel = (ctx: Ctx, file: string): string =>
  path.relative(ctx.repoRoot, file).split(path.sep).join('/');

export const isInside = (root: string, file: string): boolean =>
  file === root || file.startsWith(`${root}${path.sep}`);

export const skillAt = (ctx: Ctx, file: string): SkillInfo | undefined =>
  ctx.skills.find((skill) => isInside(skill.dir, file));

const roleOf = (ctx: Ctx, ownerRoot: string, kind: FileKind, hasSkillFile: boolean): Role => {
  if (ownerRoot === ctx.primary.dir) return 'primary';
  if (ctx.skills.some((skill) => skill.dir === ownerRoot)) return 'skill-dep';
  return !hasSkillFile && kind === 'markdown' ? 'policy' : 'script-dep';
};

// Adds a file to the bundle (once) and returns it, or returns undefined when it is excluded or blocked.
// `packageModule` bundles the `__init__.py` of a package with code as the module named after the package folder.
export const includeFile = (
  ctx: Ctx,
  file: string,
  from: string,
  packageModule = false,
): Pending | undefined => {
  const known = ctx.pending.get(file);
  if (known) return known;
  const where = `${rel(ctx, from)} -> ${rel(ctx, file)}`;
  if (!isInside(ctx.repoRoot, file)) {
    ctx.blockers.push(`${where}: path leaves the repository`);
    return undefined;
  }
  const kind = ctx.deps.fs.kind(file);
  if (kind === 'symlink') {
    ctx.blockers.push(`${where}: symlinks cannot be bundled`);
    return undefined;
  }
  if (kind !== 'file') {
    ctx.blockers.push(`${where}: file does not exist`);
    return undefined;
  }
  const { root, name } = ownerOf(ctx.deps.fs, ctx.repoRoot, file);
  const inOwner = path.relative(root, file).split(path.sep).join('/');
  const named = packageModule ? inOwner.replace(/\/__init__\.py$/, '.py') : inOwner;
  if (isSecretLike(inOwner)) {
    ctx.blockers.push(`${where}: secret-like file cannot be bundled`);
    return undefined;
  }
  const reason = exclusionReason(named);
  if (reason) {
    ctx.excluded.set(file, { source: rel(ctx, file), owner: name, reason });
    return undefined;
  }
  const fileKind = kindOf(file);
  const hasSkillFile = ctx.deps.fs.kind(path.join(root, SKILL_FILE)) === 'file';
  const role = roleOf(ctx, root, fileKind, hasSkillFile);
  const target =
    role === 'policy'
      ? policyFlatName(rel(ctx, file))
      : flatName(name, named, role === 'primary', fileKind === 'python');
  const clash = ctx.targets.get(target);
  if (clash && clash !== file) {
    ctx.blockers.push(`${where}: target name ${target} collides with ${rel(ctx, clash)}`);
    return undefined;
  }
  const text = fileKind === 'asset' ? undefined : ctx.deps.fs.readText(file);
  const pending: Pending = {
    source: file,
    target,
    role,
    owner: name,
    ownerRoot: root,
    kind: fileKind,
    text,
    edits: [],
  };
  ctx.pending.set(file, pending);
  ctx.targets.set(target, file);
  if (text !== undefined) ctx.queue.push(file);
  return pending;
};
