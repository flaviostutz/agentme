export const COMPILER_VERSION = '1.0.0';
export const BUNDLING_SCHEMA = 1;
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

// Frontmatter keys defined by agentme-edr-006 rule 02.
export const KEY_SKILL_DEPS = 'skill-deps';
export const KEY_SCRIPT_DEPS = 'script-deps';
export const KEY_BINARY_DEPS = 'binary-deps';

// Install names per command when they differ from the command (mise and Homebrew use the same names here).
export const PACKAGE_NAMES: Readonly<Record<string, string>> = {
  az: 'azure-cli',
  rg: 'ripgrep',
  python3: 'python',
  uvx: 'uv',
  npx: 'node',
  npm: 'node',
};
