import path from 'node:path';

import {
  IGNORED_DIRS,
  KEY_BINARY_DEPS,
  KEY_SCRIPT_DEPS,
  KEY_SKILL_DEPS,
  SKILL_FILE,
} from '../shared/constants';

import { parseBinaryDep } from './binary-deps';
import { parseFrontmatter, splitList } from './frontmatter';
import { scanMarkdown } from './md-refs';
import { ownerOf } from './naming';
import { parseHref } from './plan-md';
import type { Deps } from './ports';
import { resolveTsSpecifier, scanTs } from './ts-scan';

export type Finding = { skill: string; file: string; message: string };

// Folders of the repository that hold no skills of this repository.
export const NON_SKILL_DIRS: readonly string[] = [...IGNORED_DIRS, '_core', '.agents'];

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
  skillDeps: ReadonlySet<string>;
  scriptDeps: ReadonlySet<string>;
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
  const skillDeps = splitList(metadata[KEY_SKILL_DEPS]).map((item) =>
    path.resolve(scope.dir, item),
  );
  const scriptDeps = splitList(metadata[KEY_SCRIPT_DEPS]).map((item) =>
    path.resolve(scope.dir, item),
  );
  const binary = splitList(metadata[KEY_BINARY_DEPS]).flatMap((entry) => {
    try {
      parseBinaryDep(entry);
      return [];
    } catch (error) {
      return [finding(scope, skillFile, (error as Error).message)];
    }
  });
  const skills = skillDeps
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
        `skill-deps entry ${path.relative(scope.dir, dep)} is not an existing SKILL.md inside the repository`,
      ),
    );
  const scripts = scriptDeps
    .filter(
      (dep) =>
        !inRepo(scope.repoRoot, dep) || !isIndexFile(dep) || scope.deps.fs.kind(dep) !== 'file',
    )
    .map((dep) =>
      finding(
        scope,
        skillFile,
        `script-deps entry ${path.relative(scope.dir, dep)} is not an existing index.ts or index.js inside the repository`,
      ),
    );
  return [...binary, ...skills, ...scripts];
};

const markdownRefs = (scope: Scope): readonly Finding[] =>
  scope.deps.fs
    .listFiles(scope.dir)
    .filter((file) => file.endsWith('.md'))
    .flatMap((file) =>
      scanMarkdown(scope.deps.fs.readText(file)).links.flatMap((link) => {
        const parsed = parseHref(link.href);
        if (!parsed || link.inReferences) return [];
        const target = path.resolve(path.dirname(file), parsed.path);
        if (scope.deps.fs.kind(target) !== 'file' || !inRepo(scope.repoRoot, target)) return [];
        const owner = ownerOf(scope.deps.fs, scope.repoRoot, target);
        if (
          owner.root === scope.dir ||
          scope.deps.fs.kind(path.join(owner.root, SKILL_FILE)) !== 'file'
        )
          return [];
        if (path.basename(target) !== SKILL_FILE)
          return [
            finding(
              scope,
              file,
              `${link.href} points to a file of another skill; only its SKILL.md may be referenced`,
            ),
          ];
        return scope.skillDeps.has(target)
          ? []
          : [
              finding(
                scope,
                file,
                `${link.href} links to a skill that is not listed in skill-deps`,
              ),
            ];
      }),
    );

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
        return scope.scriptDeps.has(resolved.file)
          ? []
          : [
              finding(
                scope,
                file,
                `imports ${ref.specifier}, a file of another skill that is not listed in script-deps`,
              ),
            ];
      }),
    );

const makefileRefs = (scope: Scope): readonly Finding[] => {
  const makefile = path.join(scope.dir, 'Makefile');
  if (scope.deps.fs.kind(makefile) !== 'file') return [];
  return scope.deps.fs
    .readText(makefile)
    .split('\n')
    .filter((line) => /^(SCRIPT_)?DEPS\s*[:?]?=.*\.\.\//.test(line))
    .map((line) =>
      finding(
        scope,
        makefile,
        `${line.split(/[:?]?=/)[0].trim()} must be derived from the SKILL.md frontmatter, not redeclared`,
      ),
    );
};

export const checkSkill = (deps: Deps, repoRoot: string, dir: string): readonly Finding[] => {
  const skillFile = path.join(dir, SKILL_FILE);
  const frontmatter = parseFrontmatter(deps.fs.readText(skillFile));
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
    skillDeps: resolve(KEY_SKILL_DEPS),
    scriptDeps: resolve(KEY_SCRIPT_DEPS),
  };
  const findings = [
    ...declaredDeps(scope, skillFile, frontmatter.metadata),
    ...markdownRefs(scope),
    ...importRefs(scope),
    ...makefileRefs(scope),
  ];
  return findings.filter(
    (item, index) =>
      findings.findIndex((other) => other.file === item.file && other.message === item.message) ===
      index,
  );
};

// Repository-wide consistency of dependency declarations (agentme-edr-006 rule 11).
export const checkRepository = (
  deps: Deps,
  repoRoot: string,
): { skills: readonly string[]; findings: readonly Finding[] } => {
  const skills = findSkills(deps, repoRoot);
  return { skills, findings: skills.flatMap((dir) => checkSkill(deps, repoRoot, dir)) };
};
