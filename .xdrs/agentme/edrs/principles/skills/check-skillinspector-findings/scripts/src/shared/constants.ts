export const GENERATOR = 'check-skillinspector-findings';

// The one SkillSpector release whose JSON this skill reads; a different version halts the run.
export const SKILLSPECTOR_VERSION = '2.14.0';
export const SKILLSPECTOR_PYTHON = '3.13';

export const BASELINE_FILE = '.skillspector-baseline.yaml';

// Folders that never belong to a skill package (agentme-edr-005 rule 08); they inflate the score.
export const EXCLUDED_NAMES: readonly string[] = [
  'node_modules',
  'dist',
  '.cache',
  'coverage',
  '.venv',
  '__pycache__',
  '.git',
  '.tmp',
];

// Test specs describe behaviour for people and are not loaded by agents; their command examples only make the scan partial.
export const EXCLUDED_FILES: readonly string[] = ['SKILL.test.md'];

export const OSV_DB_ENV = 'SKILLSPECTOR_OSV_DB_PATH';

// Longest `Fix` text shown in chat.md and report.md, for the scanner advice and the contextual fixes.
export const FIX_MAX_WORDS = 15;
