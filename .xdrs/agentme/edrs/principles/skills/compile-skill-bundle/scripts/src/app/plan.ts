import path from 'node:path';

import { SKILL_FILE, KEY_BINARY_DEPS, KEY_SCRIPT_DEPS, KEY_SKILL_DEPS } from '../shared/constants';
import { usageError } from '../shared/errors';
import { sha256 } from '../shared/hash';

import { type BinaryDep, mergeBinaryDeps, parseBinaryDep } from './binary-deps';
import { type AppliedEdit, applyEdits } from './edits';
import { parseFrontmatter, splitList } from './frontmatter';
import {
  type NodeManifest,
  type PyManifest,
  planNodeManifest,
  planPyManifest,
  pyProjectsOf,
  readPyProjects,
} from './manifests';
import { exclusionReason } from './naming';
import {
  type Ctx,
  type Exclusion,
  type ExternalRef,
  type FileKind,
  type Role,
  type SkillInfo,
  includeFile,
  isInside,
  rel,
} from './plan-context';
import { processMarkdown } from './plan-md';
import { processPython } from './plan-py';
import { processTypescript } from './plan-ts';
import type { Deps } from './ports';
import { renderPreflight } from './preflight';

export type PlannedFile = {
  target: string;
  source: string;
  sourceRel: string;
  role: Role;
  owner: string;
  kind: FileKind;
  content: string | Uint8Array;
  sourceSha: string;
  edits: readonly AppliedEdit[];
};

export type Plan = {
  repoRoot: string;
  primary: SkillInfo;
  skills: readonly SkillInfo[];
  files: readonly PlannedFile[];
  excluded: readonly Exclusion[];
  external: readonly ExternalRef[];
  blockers: readonly string[];
  warnings: readonly string[];
  binaryDeps: readonly BinaryDep[];
  node: NodeManifest | undefined;
  python: PyManifest | undefined;
};

export const resolveSkillDir = (deps: Deps, input: string): string => {
  const absolute = path.resolve(input);
  const dir = path.basename(absolute) === SKILL_FILE ? path.dirname(absolute) : absolute;
  if (deps.fs.kind(path.join(dir, SKILL_FILE)) !== 'file')
    throw usageError(`${input} is not a skill folder (no SKILL.md)`);
  return deps.fs.real(dir);
};

export const repoRootOf = (deps: Deps, dir: string): string => {
  const result = deps.run.run('git', ['rev-parse', '--show-toplevel'], dir);
  if (result.code !== 0)
    throw usageError(
      `${dir} is not inside a git repository (bundling.json records git references)`,
    );
  return deps.fs.real(result.stdout.trim());
};

type Discovery = { skills: SkillInfo[]; scriptIndexes: string[]; blockers: string[] };

const listPaths = (value: string | undefined, base: string): string[] =>
  splitList(value).map((item) => path.resolve(base, item));

// Reads the frontmatter dependency keys of the primary skill and, transitively, of every skill-dep (agentme-edr-006 rule 02).
const discover = (deps: Deps, repoRoot: string, primaryDir: string): Discovery => {
  const result: Discovery = { skills: [], scriptIndexes: [], blockers: [] };
  const visit = (dir: string, role: SkillInfo['role'], from: string): void => {
    if (result.skills.some((skill) => skill.dir === dir)) return;
    const skillFile = path.join(dir, SKILL_FILE);
    const where = path.relative(repoRoot, from);
    if (!isInside(repoRoot, dir) || deps.fs.kind(skillFile) !== 'file') {
      result.blockers.push(
        `${where}: skill-deps entry does not point to a SKILL.md inside the repository`,
      );
      return;
    }
    const frontmatter = parseFrontmatter(deps.fs.readText(skillFile));
    if (!frontmatter) {
      result.blockers.push(`${path.relative(repoRoot, skillFile)}: missing frontmatter`);
      return;
    }
    const binaries = splitList(frontmatter.metadata[KEY_BINARY_DEPS]).flatMap((entry) => {
      try {
        return [parseBinaryDep(entry)];
      } catch (error) {
        result.blockers.push(`${path.relative(repoRoot, skillFile)}: ${(error as Error).message}`);
        return [];
      }
    });
    const skillDeps = listPaths(frontmatter.metadata[KEY_SKILL_DEPS], dir);
    const scriptDeps = listPaths(frontmatter.metadata[KEY_SCRIPT_DEPS], dir);
    result.skills.push({
      dir,
      name: path.basename(dir),
      version: frontmatter.metadata.version ?? '0.0.0',
      role,
      binaryDeps: binaries,
      skillDeps,
      scriptDeps,
    });
    for (const index of scriptDeps) {
      const valid =
        isInside(repoRoot, index) &&
        deps.fs.kind(index) === 'file' &&
        /^index\.[cm]?[jt]s$/.test(path.basename(index));
      if (valid) result.scriptIndexes.push(index);
      else
        result.blockers.push(
          `${path.relative(repoRoot, skillFile)}: script-deps entry ${path.relative(dir, index)} is not an existing index.ts or index.js inside the repository`,
        );
    }
    for (const dep of skillDeps) {
      if (path.basename(dep) !== SKILL_FILE) {
        result.blockers.push(
          `${path.relative(repoRoot, skillFile)}: skill-deps entry ${path.relative(dir, dep)} must point to a SKILL.md`,
        );
        continue;
      }
      visit(path.dirname(dep), 'skill-dep', skillFile);
    }
  };
  visit(primaryDir, 'primary', path.join(primaryDir, SKILL_FILE));
  return result;
};

const miseMinimum = (deps: Deps, repoRoot: string, tool: string): string | undefined => {
  const file = path.join(repoRoot, '.mise.toml');
  if (deps.fs.kind(file) !== 'file') return undefined;
  const match = new RegExp(`^\\s*${tool}\\s*=\\s*"?(\\d+)(?:\\.(\\d+))?`, 'm').exec(
    deps.fs.readText(file),
  );
  if (!match) return undefined;
  // 0.x versions are only compatible within the same minor.
  return match[1] === '0' && match[2] ? `0.${match[2]}` : match[1];
};

const autoBinaries = (
  deps: Deps,
  repoRoot: string,
  typescript: boolean,
  python: boolean,
): readonly BinaryDep[] => {
  const dep = (command: string, pkg: string, tool: string): BinaryDep => {
    const min = miseMinimum(deps, repoRoot, tool);
    return { command, pkg, ...(min ? { minVersion: min } : {}) };
  };
  return [
    ...(typescript ? [dep('node', 'node', 'node'), { command: 'npm', pkg: 'node' }] : []),
    ...(python ? [dep('uv', 'uv', 'uv')] : []),
  ];
};

const listUnused = (ctx: Ctx, dirs: readonly string[]): Exclusion[] =>
  dirs.flatMap((dir) => {
    const owner = path.basename(dir);
    return ctx.deps.fs
      .listFiles(dir)
      .filter((file) => !ctx.pending.has(file))
      .map((file) => {
        const inOwner = path.relative(dir, file).split(path.sep).join('/');
        const known = ctx.excluded.get(file)?.reason ?? exclusionReason(inOwner);
        return {
          source: rel(ctx, file),
          owner,
          reason: known ?? 'not reachable from SKILL.md or the entry points',
        };
      });
  });

const drain = (ctx: Ctx, pythonBundle: boolean): void => {
  while (ctx.queue.length > 0) {
    const file = ctx.queue.shift();
    const pending = file ? ctx.pending.get(file) : undefined;
    if (!pending) continue;
    if (pending.kind === 'skill' || pending.kind === 'markdown')
      processMarkdown(ctx, pending, pythonBundle);
    else if (pending.kind === 'typescript') processTypescript(ctx, pending);
    else if (pending.kind === 'python') processPython(ctx, pending);
  }
};

const finalize = (ctx: Ctx, preflight: string): readonly PlannedFile[] =>
  [...ctx.pending.values()].map((pending): PlannedFile => {
    const sourceRel = rel(ctx, pending.source);
    if (pending.text === undefined) {
      const bytes = ctx.deps.fs.readBytes(pending.source);
      return {
        target: pending.target,
        source: pending.source,
        sourceRel,
        role: pending.role,
        owner: pending.owner,
        kind: pending.kind,
        content: bytes,
        sourceSha: sha256(bytes),
        edits: [],
      };
    }
    const isPrimarySkill = pending.role === 'primary' && pending.kind === 'skill';
    const frontmatter = isPrimarySkill ? parseFrontmatter(pending.text) : undefined;
    const edits = frontmatter
      ? [
          ...pending.edits,
          {
            start: frontmatter.end,
            end: frontmatter.end,
            after: preflight,
            kind: 'preflight' as const,
            comment: 'generated pre-flight section (agentme-edr-006 rule 08)',
          },
        ]
      : pending.edits;
    const applied = applyEdits(pending.text, edits);
    return {
      target: pending.target,
      source: pending.source,
      sourceRel,
      role: pending.role,
      owner: pending.owner,
      kind: pending.kind,
      content: applied.text,
      sourceSha: sha256(pending.text),
      edits: applied.applied,
    };
  });

// Reads the sources and plans every file of the bundle without writing anything.
export const buildPlan = (deps: Deps, skillInput: string): Plan => {
  const primaryDir = resolveSkillDir(deps, skillInput);
  const repoRoot = repoRootOf(deps, primaryDir);
  const found = discover(deps, repoRoot, primaryDir);
  const primary = found.skills[0];
  if (!primary)
    throw usageError(`${skillInput}: skill could not be read:\n${found.blockers.join('\n')}`);
  const ctx: Ctx = {
    deps,
    repoRoot,
    primary,
    skills: found.skills,
    pending: new Map(),
    targets: new Map(),
    queue: [],
    excluded: new Map(),
    blockers: [...found.blockers],
    warnings: [],
    external: [],
  };
  for (const skill of found.skills)
    includeFile(ctx, path.join(skill.dir, SKILL_FILE), path.join(primaryDir, SKILL_FILE));
  for (const index of found.scriptIndexes)
    includeFile(ctx, index, path.join(primaryDir, SKILL_FILE));
  const pyFiles = found.skills.flatMap((skill) => pyProjectsOf(ctx, skill));
  const pySeeds = readPyProjects(ctx, pyFiles);
  const python = planPyManifest(ctx, pySeeds, (file, from) => includeFile(ctx, file, from));
  drain(ctx, pySeeds.length > 0);
  const included = [...ctx.pending.values()];
  const node = planNodeManifest(ctx, included);
  const typescript = node !== undefined;
  const binaries = mergeBinaryDeps([
    found.skills.flatMap((skill) => skill.binaryDeps),
    autoBinaries(deps, repoRoot, typescript, python !== undefined),
  ]);
  const owners = [
    ...new Set(
      included
        .map((file) => file.ownerRoot)
        .filter((root) => deps.fs.kind(path.join(root, SKILL_FILE)) === 'file'),
    ),
  ];
  const preflight = renderPreflight({
    skillName: primary.name,
    sourcePath: rel(ctx, primaryDir),
    binaries,
    typescript,
  });
  const files = finalize(ctx, preflight);
  const pythonModules = files
    .filter((file) => file.kind === 'python')
    .map((file) => file.target.slice(0, -'.py'.length))
    .sort();
  return {
    repoRoot,
    primary,
    skills: found.skills,
    files: [...files].sort((left, right) => left.target.localeCompare(right.target)),
    excluded: [
      ...ctx.excluded.values(),
      ...listUnused(ctx, owners).filter(
        (item) => !ctx.excluded.has(path.join(repoRoot, item.source)),
      ),
    ].sort((left, right) => left.source.localeCompare(right.source)),
    external: ctx.external,
    blockers: [...new Set(ctx.blockers)],
    warnings: [...new Set(ctx.warnings)],
    binaryDeps: binaries,
    node,
    python: python ? { ...python, modules: pythonModules } : undefined,
  };
};
