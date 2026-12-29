import path from 'node:path';

import {
  IGNORED_DIRS,
  KEY_BIN,
  KEY_RES,
  KEY_SCRIPTS,
  KEY_SKILLS,
  RETIRED_KEYS,
  SKILL_FILE,
} from '../shared/constants';

import { parseBinaryDep } from './binary-deps';
import { parseFrontmatter, splitList } from './frontmatter';
import { scanMarkdown } from './md-refs';
import { ownerOf } from './naming';
import { parseHref } from './plan-md';
import type { Deps } from './ports';
import { findPreflight } from './preflight';
import { resolveTsSpecifier, scanTs } from './ts-scan';

export type Finding = { skill: string; file: string; message: string };

// Folders of the repository that hold no skills of this repository: `_core` is read-only and `_local` is never distributed.
export const NON_SKILL_DIRS: readonly string[] = [...IGNORED_DIRS, '_core', '_local', '.agents'];

const isIndexFile = (file: string): boolean => /^index\.[cm]?[jt]s$/.test(path.basename(file));

export const findSkills = (deps: Deps, repoRoot: string): readonly string[] =>
  deps.fs
    .listFiles(repoRoot)
    .filter((file) => path.basename(file) === SKILL_FILE)
    .map((file) => path.dirname(file))
    .filter(
      (dir) =>
        !path
          .relative(repoRoot, dir)
          .split(path.sep)
          .some((part) => NON_SKILL_DIRS.includes(part)),
    );

type Scope = {
  deps: Deps;
  repoRoot: string;
  dir: string;
  skill: string;
  skillText: string;
  depsSkills: ReadonlySet<string>;
  depsScripts: ReadonlySet<string>;
  depsRes: ReadonlySet<string>;
};

const inRepo = (repoRoot: string, target: string): boolean =>
  !path.relative(repoRoot, target).startsWith('..');

const finding = (scope: Scope, file: string, message: string): Finding => ({
  skill: scope.skill,
  file: path.relative(scope.repoRoot, file),
  message,
});

const declaredDeps = (
  scope: Scope,
  skillFile: string,
  metadata: Readonly<Record<string, string>>,
): readonly Finding[] => {
  const retired = Object.entries(RETIRED_KEYS)
    .filter(([old]) => metadata[old] !== undefined)
    .map(([old, replacement]) =>
      finding(scope, skillFile, `metadata key ${old} is retired, rename it to ${replacement}`),
    );
  const preflight = findPreflight(scope.skillText);
  const binary = splitList(metadata[KEY_BIN]).flatMap((entry) => {
    try {
      const parsed = parseBinaryDep(entry);
      return preflight?.directions.has(parsed.command)
        ? []
        : [
            finding(
              scope,
              skillFile,
              `${KEY_BIN} entry ${entry} has no install-direction item in the Pre-flight step`,
            ),
          ];
    } catch (error) {
      return [finding(scope, skillFile, (error as Error).message)];
    }
  });
  const skills = [...scope.depsSkills]
    .filter(
      (dep) =>
        !inRepo(scope.repoRoot, dep) ||
        path.basename(dep) !== SKILL_FILE ||
        scope.deps.fs.kind(dep) !== 'file',
    )
    .map((dep) =>
      finding(
        scope,
        skillFile,
        `${KEY_SKILLS} entry ${path.relative(scope.dir, dep)} is not an existing SKILL.md inside the repository`,
      ),
    );
  const scripts = [...scope.depsScripts]
    .filter(
      (dep) =>
        !inRepo(scope.repoRoot, dep) || !isIndexFile(dep) || scope.deps.fs.kind(dep) !== 'file',
    )
    .map((dep) =>
      finding(
        scope,
        skillFile,
        `${KEY_SCRIPTS} entry ${path.relative(scope.dir, dep)} is not an existing index.ts or index.js inside the repository`,
      ),
    );
  const resources = [...scope.depsRes]
    .filter((dep) => !inRepo(scope.repoRoot, dep) || scope.deps.fs.kind(dep) !== 'file')
    .map((dep) =>
      finding(
        scope,
        skillFile,
        `${KEY_RES} entry ${path.relative(scope.dir, dep)} is not an existing file inside the repository`,
      ),
    );
  return [...retired, ...binary, ...skills, ...scripts, ...resources];
};

// Instruction links of SKILL.md that leave the skill folder must be declared, or the bundle would lose them.
const instructionLinks = (scope: Scope, skillFile: string): readonly Finding[] =>
  scanMarkdown(scope.skillText).links.flatMap((link) => {
    const parsed = parseHref(link.href);
    if (!parsed || !link.inInstructions) return [];
    const target = path.resolve(scope.dir, parsed.path);
    if (scope.deps.fs.kind(target) !== 'file' || !inRepo(scope.repoRoot, target)) return [];
    if (!path.relative(scope.dir, target).startsWith('..')) return [];
    const declared =
      path.basename(target) === SKILL_FILE
        ? scope.depsSkills.has(target)
        : scope.depsRes.has(target);
    const key = path.basename(target) === SKILL_FILE ? KEY_SKILLS : KEY_RES;
    return declared
      ? []
      : [
          finding(
            scope,
            skillFile,
            `Instruction link ${link.href} points outside the skill and is not listed in ${key}`,
          ),
        ];
  });

const importRefs = (scope: Scope): readonly Finding[] =>
  scope.deps.fs
    .listFiles(scope.dir)
    .filter((file) => /\.(ts|tsx|js|mjs|cjs)$/.test(file))
    .flatMap((file) =>
      scanTs(scope.deps.fs.readText(file), file).refs.flatMap((ref) => {
        const resolved = resolveTsSpecifier(scope.deps.fs, file, ref.specifier);
        if (!resolved || !inRepo(scope.repoRoot, resolved.file)) return [];
        const owner = ownerOf(scope.deps.fs, scope.repoRoot, resolved.file);
        if (
          owner.root === scope.dir ||
          scope.deps.fs.kind(path.join(owner.root, SKILL_FILE)) !== 'file'
        )
          return [];
        return scope.depsScripts.has(resolved.file)
          ? []
          : [
              finding(
                scope,
                file,
                `imports ${ref.specifier}, a file of another skill that is not listed in ${KEY_SCRIPTS}`,
              ),
            ];
      }),
    );

// A script library skill is imported only through the dependent's scripts/src/shared/<lib>.ts re-export (agentme-edr-005 rule 03).
const libraryLayering = (scope: Scope, index: string): readonly Finding[] => {
  const { fs } = scope.deps;
  const { root } = ownerOf(fs, scope.repoRoot, index);
  const libSkill = path.join(root, SKILL_FILE);
  if (root === scope.dir || fs.kind(libSkill) !== 'file') return [];
  const lib = path.basename(root);
  const sourceDir = path.join(scope.dir, 'scripts', 'src');
  const reexport = path.join(sourceDir, 'shared', `${lib}.ts`);
  const nested =
    parseFrontmatter(fs.readText(libSkill))?.metadata[KEY_SCRIPTS] === undefined
      ? []
      : [finding(scope, libSkill, `script library ${lib} must not declare ${KEY_SCRIPTS}`)];
  const reexportOk =
    fs.kind(reexport) === 'file' && fs.readText(reexport).includes(`${lib}/scripts/src/index`);
  const missing = reexportOk
    ? []
    : [finding(scope, reexport, `must exist and import ${lib}/scripts/src/index`)];
  const stray =
    fs.kind(sourceDir) === 'dir'
      ? fs
          .listFiles(sourceDir)
          .filter((file) => file.endsWith('.ts') && file !== reexport)
          .filter((file) => fs.readText(file).includes(`${lib}/scripts`))
          .map((file) =>
            finding(scope, file, `only scripts/src/shared/${lib}.ts may import ${lib}`),
          )
      : [];
  return [...nested, ...missing, ...stray];
};

const layeringRefs = (scope: Scope): readonly Finding[] =>
  [...scope.depsScripts]
    .filter((dep) => isIndexFile(dep) && scope.deps.fs.kind(dep) === 'file')
    .flatMap((dep) => libraryLayering(scope, dep));

export const checkSkill = (deps: Deps, repoRoot: string, dir: string): readonly Finding[] => {
  const skillFile = path.join(dir, SKILL_FILE);
  const skillText = deps.fs.readText(skillFile);
  const frontmatter = parseFrontmatter(skillText);
  const skill = path.basename(dir);
  if (!frontmatter)
    return [{ skill, file: path.relative(repoRoot, skillFile), message: 'missing frontmatter' }];
  const resolve = (key: string): ReadonlySet<string> =>
    new Set(splitList(frontmatter.metadata[key]).map((item) => path.resolve(dir, item)));
  const scope: Scope = {
    deps,
    repoRoot,
    dir,
    skill,
    skillText,
    depsSkills: resolve(KEY_SKILLS),
    depsScripts: resolve(KEY_SCRIPTS),
    depsRes: resolve(KEY_RES),
  };
  const findings = [
    ...declaredDeps(scope, skillFile, frontmatter.metadata),
    ...instructionLinks(scope, skillFile),
    ...importRefs(scope),
    ...layeringRefs(scope),
  ];
  return findings.filter(
    (item, index) =>
      findings.findIndex((other) => other.file === item.file && other.message === item.message) ===
      index,
  );
};

// Bundlability of every skill: declarations resolve and nothing the bundle needs is undeclared (agentme-edr-006 rule 11).
export const checkRepository = (
  deps: Deps,
  repoRoot: string,
): { skills: readonly string[]; findings: readonly Finding[] } => {
  const skills = findSkills(deps, repoRoot);
  return { skills, findings: skills.flatMap((dir) => checkSkill(deps, repoRoot, dir)) };
};
