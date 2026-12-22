import path from 'node:path';

import {
  SKILL_FILE,
  KEY_BIN,
  KEY_RES,
  KEY_SCRIPTS,
  KEY_SKILLS,
  RETIRED_KEYS,
} from '../shared/constants';
import { usageError } from '../shared/errors';
import { sha256 } from '../shared/hash';

import { type BinaryDep, formatBinaryDep, mergeBinaryDeps, parseBinaryDep } from './binary-deps';
import { type AppliedEdit, type Edit, applyEdits } from './edits';
import { dropMetadataKeys, parseFrontmatter, setMetadataKeys, splitList } from './frontmatter';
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
  type Pending,
  type Role,
  type SkillInfo,
  includeFile,
  isInside,
  rel,
} from './plan-context';
import { processMarkdown } from './plan-md';
import { processProse } from './plan-prose';
import { processPython } from './plan-py';
import { processTypescript } from './plan-ts';
import type { Deps } from './ports';
import {
  DEFAULT_DIRECTIONS,
  type PreflightBinary,
  findPreflight,
  renderEmbeddedPreflight,
  renderPreflight,
} from './preflight';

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

// Parses deps-bin; each entry needs an install-direction item in the skill's own Pre-flight step (agentme-edr-006 rule 08).
const binariesOf = (
  value: string | undefined,
  preflight: SkillInfo['preflight'],
  here: string,
  blockers: string[],
): BinaryDep[] =>
  splitList(value).flatMap((entry) => {
    try {
      const binary = parseBinaryDep(entry);
      if (!preflight?.directions.has(binary.command))
        blockers.push(
          `${here}: ${KEY_BIN} entry ${entry} has no install-direction item in its Pre-flight step (agentme-edr-006 rule 08)`,
        );
      return [binary];
    } catch (error) {
      blockers.push(`${here}: ${(error as Error).message}`);
      return [];
    }
  });

// deps-scripts entries must be existing index files of the repository.
const validIndexes = (
  deps: Deps,
  repoRoot: string,
  indexes: readonly string[],
  here: string,
  blockers: string[],
): string[] =>
  indexes.filter((index) => {
    const valid =
      isInside(repoRoot, index) &&
      deps.fs.kind(index) === 'file' &&
      /^index\.[cm]?[jt]s$/.test(path.basename(index));
    if (!valid)
      blockers.push(
        `${here}: ${KEY_SCRIPTS} entry ${path.relative(repoRoot, index)} is not an existing index.ts or index.js inside the repository`,
      );
    return valid;
  });

// Reads the core dependency keys of the primary skill and, transitively, of every deps-skills entry (_core-adr-policy-025).
const discover = (deps: Deps, repoRoot: string, primaryDir: string): Discovery => {
  const result: Discovery = { skills: [], scriptIndexes: [], blockers: [] };
  const visit = (dir: string, role: SkillInfo['role'], from: string): void => {
    if (result.skills.some((skill) => skill.dir === dir)) return;
    const skillFile = path.join(dir, SKILL_FILE);
    const where = path.relative(repoRoot, from);
    const here = path.relative(repoRoot, skillFile);
    if (!isInside(repoRoot, dir) || deps.fs.kind(skillFile) !== 'file') {
      result.blockers.push(
        `${where}: ${KEY_SKILLS} entry does not point to a SKILL.md inside the repository`,
      );
      return;
    }
    const text = deps.fs.readText(skillFile);
    const frontmatter = parseFrontmatter(text);
    if (!frontmatter) {
      result.blockers.push(`${here}: missing frontmatter`);
      return;
    }
    for (const [old, replacement] of Object.entries(RETIRED_KEYS)) {
      if (frontmatter.metadata[old] !== undefined)
        result.blockers.push(
          `${here}: metadata key ${old} is retired, rename it to ${replacement}`,
        );
    }
    const preflight = findPreflight(text);
    const binaries = binariesOf(frontmatter.metadata[KEY_BIN], preflight, here, result.blockers);
    const skillDeps = listPaths(frontmatter.metadata[KEY_SKILLS], dir);
    const scriptDeps = listPaths(frontmatter.metadata[KEY_SCRIPTS], dir);
    const resDeps = listPaths(frontmatter.metadata[KEY_RES], dir);
    result.skills.push({
      dir,
      name: path.basename(dir),
      version: frontmatter.metadata.version ?? '0.0.0',
      role,
      binaryDeps: binaries,
      skillDeps,
      scriptDeps,
      resDeps,
      preflight,
    });
    for (const resource of resDeps) {
      if (!isInside(repoRoot, resource) || deps.fs.kind(resource) !== 'file')
        result.blockers.push(
          `${here}: ${KEY_RES} entry ${path.relative(dir, resource)} is not an existing file inside the repository`,
        );
    }
    result.scriptIndexes.push(...validIndexes(deps, repoRoot, scriptDeps, here, result.blockers));
    for (const dep of skillDeps) {
      if (path.basename(dep) !== SKILL_FILE) {
        result.blockers.push(
          `${here}: ${KEY_SKILLS} entry ${path.relative(dir, dep)} must point to a SKILL.md`,
        );
        continue;
      }
      visit(path.dirname(dep), 'skill-dep', skillFile);
    }
  };
  visit(primaryDir, 'primary', path.join(primaryDir, SKILL_FILE));
  return result;
};

// Commands the bundle layout needs and the merged list may lack: npm replaces the pnpm of the sources, uv comes with a Python bundle.
const withLayoutBinaries = (
  merged: readonly BinaryDep[],
  typescript: boolean,
  python: boolean,
): readonly BinaryDep[] => {
  const base = typescript ? merged.filter((dep) => dep.command !== 'pnpm') : merged;
  return mergeBinaryDeps([
    base,
    ...(typescript ? [[{ command: 'node' }, { command: 'npm' }]] : []),
    ...(python ? [[{ command: 'uv', minVersion: '0.3' }]] : []),
  ]);
};

// The install direction of a merged entry: from the skill that declares the same minimum, else any skill, else the compiler default.
const directionsFor = (
  skills: readonly SkillInfo[],
  merged: readonly BinaryDep[],
): ReadonlyMap<string, string> =>
  new Map(
    merged.flatMap((dep) => {
      const candidates = skills.flatMap((skill) => {
        const text = skill.preflight?.directions.get(dep.command);
        const own = skill.binaryDeps.find((item) => item.command === dep.command);
        return text && own ? [{ text, same: own.minVersion === dep.minVersion }] : [];
      });
      const text =
        candidates.find((item) => item.same)?.text ??
        candidates[0]?.text ??
        DEFAULT_DIRECTIONS[dep.command];
      return text ? [[dep.command, text] as const] : [];
    }),
  );

// Which skills run scripts of the bundle: the ones with files of their own or with deps-scripts entries.
const scriptUsers = (
  skills: readonly SkillInfo[],
  included: readonly Pending[],
  kind: FileKind,
): ReadonlySet<SkillInfo> =>
  new Set(
    skills.filter(
      (skill) =>
        skill.scriptDeps.length > 0 ||
        included.some((file) => file.ownerRoot === skill.dir && file.kind === kind),
    ),
  );

// Splits each merged command by need: the primary skill's own commands are checked up front; a command only embedded skills need
// carries their names, so the generated Pre-flight checks it right before their first use (agentme-edr-006 rule 08).
const withUsers = (
  skills: readonly SkillInfo[],
  merged: readonly BinaryDep[],
  layout: readonly { commands: readonly string[]; users: ReadonlySet<SkillInfo> }[],
): readonly PreflightBinary[] =>
  merged.map((dep) => {
    const users = new Set([
      ...skills.filter((skill) => skill.binaryDeps.some((item) => item.command === dep.command)),
      ...layout
        .filter((entry) => entry.commands.includes(dep.command))
        .flatMap((entry) => [...entry.users]),
    ]);
    const embedded = [...users].filter((skill) => skill.role !== 'primary');
    return users.size === 0 || embedded.length < users.size
      ? dep
      : { ...dep, usedBy: embedded.map((skill) => skill.name) };
  });

// Once every make target named in the skills is inlined, the bundle runs no make (nor the mise wrapper of its recipes).
const withoutMake = (ctx: Ctx, merged: readonly BinaryDep[]): readonly BinaryDep[] => {
  if (ctx.make.inlined === 0 || ctx.make.unresolved > 0) return merged;
  return merged.filter(
    (dep) => dep.command !== 'make' && !(ctx.make.usedMise && dep.command === 'mise'),
  );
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

const DEPS_KEYS = [KEY_SKILLS, KEY_SCRIPTS, KEY_RES, KEY_BIN];

// Compiled frontmatter: the deps-* keys are dropped (the bundle embeds what they named); the primary keeps the merged deps-bin.
const embeddedPointer = (skill: SkillInfo): string | undefined =>
  skill.preflight ? renderEmbeddedPreflight() : undefined;

const frontmatterEdit = (text: string, bin: string | undefined): Edit | undefined => {
  const frontmatter = parseFrontmatter(text);
  if (!frontmatter) return undefined;
  const dropped = dropMetadataKeys(text, DEPS_KEYS);
  const next = bin ? setMetadataKeys(dropped, { [KEY_BIN]: bin }) : dropped;
  const after = next.slice(0, parseFrontmatter(next)?.end ?? 0);
  if (after === text.slice(0, frontmatter.end)) return undefined;
  return {
    start: 0,
    end: frontmatter.end,
    after,
    kind: 'frontmatter',
    comment: bin
      ? 'deps-skills, deps-scripts and deps-res dropped; deps-bin merged over every embedded skill (agentme-edr-006 rule 08)'
      : 'deps-* keys dropped, the primary SKILL.md of the bundle holds the merged deps-bin (agentme-edr-006 rule 08)',
  };
};

// Replaces the source Pre-flight step, or inserts the generated one as the first step of Instructions.
const preflightEdit = (
  text: string,
  source: SkillInfo['preflight'],
  generated: string | undefined,
  comment: string,
): Edit | undefined => {
  if (source) {
    const trailing = /\s*$/.exec(text.slice(source.start, source.end))?.[0] ?? '';
    return {
      start: source.start,
      end: source.end,
      after: generated === undefined ? '' : `${generated}${trailing}`,
      kind: 'preflight',
      comment,
    };
  }
  if (generated === undefined) return undefined;
  const instructions = /^## Instructions[ \t]*\n/im.exec(text);
  const at = instructions
    ? instructions.index + instructions[0].length
    : (parseFrontmatter(text)?.end ?? 0);
  return { start: at, end: at, after: `\n${generated}\n`, kind: 'preflight', comment };
};

type Generated = { primary: (heading: '##' | '###') => string | undefined };

const finalize = (
  ctx: Ctx,
  generated: Generated,
  bin: string | undefined,
): readonly PlannedFile[] =>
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
    const skill = ctx.skills.find((item) => path.join(item.dir, SKILL_FILE) === pending.source);
    const isPrimarySkill = pending.role === 'primary' && pending.kind === 'skill';
    const extra: Edit[] =
      skill && pending.kind === 'skill'
        ? [
            frontmatterEdit(pending.text, isPrimarySkill ? bin : undefined),
            preflightEdit(
              pending.text,
              skill.preflight,
              isPrimarySkill
                ? generated.primary(/^## Instructions[ \t]*$/im.test(pending.text) ? '###' : '##')
                : embeddedPointer(skill),
              isPrimarySkill
                ? 'generated merged Pre-flight (agentme-edr-006 rule 08)'
                : 'Pre-flight of an embedded skill replaced by a pointer (agentme-edr-006 rule 08)',
            ),
          ].filter((edit): edit is Edit => edit !== undefined)
        : [];
    const frontmatterEnd = extra.some((edit) => edit.kind === 'frontmatter')
      ? (parseFrontmatter(pending.text)?.end ?? 0)
      : 0;
    // A path-like mention inside the frontmatter would overlap the rewritten frontmatter.
    const edits = [...pending.edits.filter((edit) => edit.start >= frontmatterEnd), ...extra];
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
    make: { inlined: 0, unresolved: 0, usedMise: false },
  };
  for (const skill of found.skills) {
    includeFile(ctx, path.join(skill.dir, SKILL_FILE), path.join(primaryDir, SKILL_FILE));
    for (const resource of skill.resDeps)
      if (deps.fs.kind(resource) === 'file')
        includeFile(ctx, resource, path.join(skill.dir, SKILL_FILE));
  }
  for (const index of found.scriptIndexes)
    includeFile(ctx, index, path.join(primaryDir, SKILL_FILE));
  const pyFiles = found.skills.flatMap((skill) => pyProjectsOf(ctx, skill));
  const pySeeds = readPyProjects(ctx, pyFiles);
  const python = planPyManifest(ctx, pySeeds, (file, from) => includeFile(ctx, file, from));
  drain(ctx, pySeeds.length > 0);
  const included = [...ctx.pending.values()];
  const node = planNodeManifest(ctx, included);
  const typescript = node !== undefined;
  processProse(ctx, typescript);
  const binaries = withLayoutBinaries(
    withoutMake(ctx, mergeBinaryDeps(found.skills.map((skill) => skill.binaryDeps))),
    typescript,
    python !== undefined,
  );
  const owners = [
    ...new Set(
      included
        .map((file) => file.ownerRoot)
        .filter((root) => deps.fs.kind(path.join(root, SKILL_FILE)) === 'file'),
    ),
  ];
  const directions = directionsFor(found.skills, binaries);
  const tsUsers = scriptUsers(found.skills, included, 'typescript');
  const pyUsers = scriptUsers(found.skills, included, 'python');
  const preflightBinaries = withUsers(found.skills, binaries, [
    { commands: ['node', 'npm'], users: typescript ? tsUsers : new Set() },
    { commands: ['uv'], users: python ? pyUsers : new Set() },
  ]);
  const generated: Generated = {
    primary: (heading) =>
      binaries.length === 0
        ? undefined
        : renderPreflight({
            skillName: primary.name,
            sourcePath: rel(ctx, primaryDir),
            binaries: preflightBinaries,
            directions,
            typescript,
            python: python !== undefined,
            primaryScripts: tsUsers.has(primary) || pyUsers.has(primary),
            heading,
          }),
  };
  const files = finalize(
    ctx,
    generated,
    binaries.length > 0 ? binaries.map((binary) => formatBinaryDep(binary)).join(', ') : undefined,
  );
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
