import path from 'node:path';

import { KEY_SCRIPT_DEPS, KEY_SKILL_DEPS, SKILL_FILE } from '../shared/constants';

import { findSkills } from './check';
import { parseFrontmatter, setMetadataKeys, splitList } from './frontmatter';
import { scanMarkdown } from './md-refs';
import { parseHref } from './plan-md';
import type { Deps } from './ports';

export type SkillSuggestion = {
  skill: string;
  skillFile: string;
  // Values derived from the Makefile; the only ones --write applies.
  skillDeps: readonly string[];
  scriptDeps: readonly string[];
  // Skills linked in prose that are not in skill-deps: a human decides.
  linkedSkills: readonly string[];
  // Commands found in shell code blocks: a human decides.
  binaryCandidates: readonly string[];
  written: boolean;
};

// Commands the compiler adds on its own, shell built-ins and file utilities are not worth declaring.
const NOT_CANDIDATES = new Set([
  'cd',
  'echo',
  'cat',
  'ls',
  'export',
  'set',
  'if',
  'for',
  'then',
  'else',
  'fi',
  'do',
  'done',
  'mkdir',
  'rm',
  'cp',
  'mv',
  'test',
  'exit',
  'read',
  'printf',
  'source',
  'true',
  'false',
  'while',
  'case',
  'esac',
  'pwd',
  'touch',
  'chmod',
  'sed',
  'awk',
  'grep',
  'head',
  'tail',
  'sort',
  'wc',
  'tee',
  'diff',
  'find',
  'npx',
  'npm',
  'node',
  'uv',
  'uvx',
  'pnpm',
  'tsx',
  'python',
  'python3',
  'make',
  'sh',
  'bash',
  'env',
  'which',
  'command',
  'open',
  'unzip',
  'zip',
]);

const makefileValues = (deps: Deps, dir: string, name: string): readonly string[] => {
  const makefile = path.join(dir, 'Makefile');
  if (deps.fs.kind(makefile) !== 'file') return [];
  const line = deps.fs
    .readText(makefile)
    .split('\n')
    .find((candidate) => new RegExp(`^${name}\\s*[:?]?=`).test(candidate));
  return line
    ? line
        .replace(/^[^=]*=/, '')
        .trim()
        .split(/\s+/)
        .filter((item) => item.startsWith('../'))
    : [];
};

const scriptIndex = (deps: Deps, dependency: string): string | undefined =>
  ['scripts/src/index.ts', 'scripts/src/index.js', 'src/index.ts', 'index.ts']
    .map((item) => path.join(dependency, item))
    .find((file) => deps.fs.kind(file) === 'file');

const linkedSkills = (
  deps: Deps,
  repoRoot: string,
  dir: string,
  declared: ReadonlySet<string>,
): readonly string[] => {
  const found = deps.fs
    .listFiles(dir)
    .filter((file) => file.endsWith('.md'))
    .flatMap((file) =>
      scanMarkdown(deps.fs.readText(file)).links.flatMap((link) => {
        const parsed = parseHref(link.href);
        if (!parsed || link.inReferences || path.basename(parsed.path) !== SKILL_FILE) return [];
        const target = path.resolve(path.dirname(file), parsed.path);
        const outside =
          path.dirname(target) !== dir && !path.relative(repoRoot, target).startsWith('..');
        return outside && deps.fs.kind(target) === 'file' && !declared.has(target) ? [target] : [];
      }),
    );
  return [...new Set(found)].map((target) => path.relative(dir, target));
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

const suggestFor = (deps: Deps, repoRoot: string, dir: string, write: boolean): SkillSuggestion => {
  const skillFile = path.join(dir, SKILL_FILE);
  const text = deps.fs.readText(skillFile);
  const metadata = parseFrontmatter(text)?.metadata ?? {};
  const skillDeps = makefileValues(deps, dir, 'DEPS').map((dep) => `${dep}/${SKILL_FILE}`);
  const scriptDeps = makefileValues(deps, dir, 'SCRIPT_DEPS').flatMap((dep) => {
    const index = scriptIndex(deps, path.resolve(dir, dep));
    return index ? [path.relative(dir, index)] : [];
  });
  const declared = new Set(
    [...splitList(metadata[KEY_SKILL_DEPS]), ...skillDeps].map((item) => path.resolve(dir, item)),
  );
  const entries: Record<string, string> = {
    ...(skillDeps.length > 0 && metadata[KEY_SKILL_DEPS] === undefined
      ? { [KEY_SKILL_DEPS]: skillDeps.join(', ') }
      : {}),
    ...(scriptDeps.length > 0 && metadata[KEY_SCRIPT_DEPS] === undefined
      ? { [KEY_SCRIPT_DEPS]: scriptDeps.join(', ') }
      : {}),
  };
  const apply = write && Object.keys(entries).length > 0;
  if (apply) deps.fs.writeFile(skillFile, setMetadataKeys(text, entries));
  return {
    skill: path.basename(dir),
    skillFile: path.relative(repoRoot, skillFile),
    skillDeps,
    scriptDeps,
    linkedSkills: linkedSkills(deps, repoRoot, dir, declared),
    binaryCandidates: binaryCandidates(text),
    written: apply,
  };
};

// Proposes frontmatter dependency keys for existing skills (agentme-edr-006 rule 11); only Makefile-derived values are ever written.
export const suggestMetadata = (
  deps: Deps,
  repoRoot: string,
  write: boolean,
): readonly SkillSuggestion[] =>
  findSkills(deps, repoRoot).map((dir) => suggestFor(deps, repoRoot, dir, write));
