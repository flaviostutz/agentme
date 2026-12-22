export const COMPILER_VERSION = '2.5.0';
export const BUNDLING_SCHEMA = 2;
export const BUNDLING_FILE = 'bundling.json';
export const SKILL_FILE = 'SKILL.md';
export const TOOL_NAME = 'compile-skill-bundle';

// Directories that never belong to a skill source tree and are never listed.
export const IGNORED_DIRS: readonly string[] = [
  'node_modules',
  '.git',
  '.cache',
  'dist',
  '__pycache__',
  '.venv',
  '.tmp',
];

// Frontmatter keys defined by _core-adr-policy-025.
export const KEY_SKILLS = 'deps-skills';
export const KEY_SCRIPTS = 'deps-scripts';
export const KEY_RES = 'deps-res';
export const KEY_BIN = 'deps-bin';

// Keys retired by agentme-edr-006 rule 02, with the key that replaces each.
export const RETIRED_KEYS: Readonly<Record<string, string>> = {
  'skill-deps': KEY_SKILLS,
  'script-deps': KEY_SCRIPTS,
  'binary-deps': KEY_BIN,
};
