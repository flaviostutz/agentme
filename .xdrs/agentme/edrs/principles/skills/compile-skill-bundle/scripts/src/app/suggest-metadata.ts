import path from 'node:path';

import { SKILL_FILE } from '../shared/constants';

import { findSkills } from './check';
import { scanMarkdown } from './md-refs';
import { ownerOf } from './naming';
import { parseHref } from './plan-md';
import type { Deps } from './ports';
import { resolveTsSpecifier, scanTs } from './ts-scan';

export type SkillSuggestion = {
  skill: string;
  skillFile: string;
  // Instruction links to the SKILL.md of other skills (deps-skills candidates).
  depsSkills: readonly string[];
  // Index files of other skills imported by the skill's scripts (deps-scripts candidates).
  depsScripts: readonly string[];
  // Instruction links to other files outside the skill folder (deps-res candidates).
  depsRes: readonly string[];
  // Package manager of the skill's scripts folder, from its lockfile (the deps-bin manager of core rule 14).
  manager: string | undefined;
  // Commands found in shell code blocks (deps-bin candidates).
  binaryCandidates: readonly string[];
};

// Shell built-ins, file utilities and tools the bundle layout already implies are not worth declaring.
const NOT_CANDIDATES = new Set(
  'cd echo cat ls export set if for then else fi do done mkdir rm cp mv test exit read printf source true false while case esac pwd touch chmod sed awk grep head tail sort wc tee diff find npx npm node uv uvx pnpm tsx python python3 make sh bash env which command open unzip zip'.split(
    ' ',
  ),
);

// Index files of other skills that the skill's own scripts import (deps-scripts candidates).
const importedScriptIndexes = (deps: Deps, repoRoot: string, dir: string): readonly string[] => {
  const found = deps.fs
    .listFiles(dir)
    .filter((file) => /\.(ts|tsx|js|mjs|cjs)$/.test(file))
    .flatMap((file) =>
      scanTs(deps.fs.readText(file), file).refs.flatMap((ref) => {
        const resolved = resolveTsSpecifier(deps.fs, file, ref.specifier);
        if (!resolved || !/^index\.[cm]?[jt]s$/.test(path.basename(resolved.file))) return [];
        const { root } = ownerOf(deps.fs, repoRoot, resolved.file);
        const library = root !== dir && deps.fs.kind(path.join(root, SKILL_FILE)) === 'file';
        return library ? [path.relative(dir, resolved.file)] : [];
      }),
    );
  return [...new Set(found)];
};

// Relative paths of the Instruction links of SKILL.md that leave the skill folder, split into skills and other files.
const instructionLinks = (
  deps: Deps,
  repoRoot: string,
  dir: string,
  text: string,
): { skills: readonly string[]; resources: readonly string[] } => {
  const targets = scanMarkdown(text)
    .links.filter((link) => link.inInstructions)
    .flatMap((link) => {
      const parsed = parseHref(link.href);
      if (!parsed) return [];
      const target = path.resolve(dir, parsed.path);
      const outside = path.relative(dir, target).startsWith('..');
      const inRepo = !path.relative(repoRoot, target).startsWith('..');
      return outside && inRepo && deps.fs.kind(target) === 'file' ? [target] : [];
    });
  const unique = [...new Set(targets)].map((target) => path.relative(dir, target));
  return {
    skills: unique.filter((item) => path.basename(item) === SKILL_FILE),
    resources: unique.filter((item) => path.basename(item) !== SKILL_FILE),
  };
};

const managerOf = (deps: Deps, dir: string): string | undefined => {
  const has = (name: string): boolean => deps.fs.kind(path.join(dir, 'scripts', name)) === 'file';
  if (has('pnpm-lock.yaml')) return 'pnpm';
  if (has('package-lock.json')) return 'npm';
  if (has('pyproject.toml')) return 'uv';
  return has('package.json') ? 'pnpm or npm (no lockfile)' : undefined;
};

const binaryCandidates = (text: string): readonly string[] => {
  const blocks = [...text.matchAll(/^```(?:bash|sh|shell|zsh)\n([\s\S]*?)^```/gm)].map(
    (match) => match[1],
  );
  const commands = blocks
    .flatMap((block) => block.split('\n'))
    .map((line) => /^\s*(?:\$\s*)?([a-z][\w.-]*)(?:\s|$)/.exec(line)?.[1])
    .filter((command): command is string => command !== undefined && !NOT_CANDIDATES.has(command));
  return [...new Set(commands)];
};

const suggestFor = (deps: Deps, repoRoot: string, dir: string): SkillSuggestion => {
  const skillFile = path.join(dir, SKILL_FILE);
  const text = deps.fs.readText(skillFile);
  const links = instructionLinks(deps, repoRoot, dir, text);
  return {
    skill: path.basename(dir),
    skillFile: path.relative(repoRoot, skillFile),
    depsSkills: links.skills,
    depsScripts: importedScriptIndexes(deps, repoRoot, dir),
    depsRes: links.resources,
    manager: managerOf(deps, dir),
    binaryCandidates: binaryCandidates(text),
  };
};

// Proposes deps-* values for existing skills from their Instruction links, script imports and lockfiles; a human decides (agentme-edr-006 rule 02).
export const suggestMetadata = (deps: Deps, repoRoot: string): readonly SkillSuggestion[] =>
  findSkills(deps, repoRoot).map((dir) => suggestFor(deps, repoRoot, dir));
