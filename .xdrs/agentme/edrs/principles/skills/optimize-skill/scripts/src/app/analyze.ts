import { parseClaudeCode } from '../adapters/harness/claude-code';
import { parseCopilot } from '../adapters/harness/copilot';
import { notFoundError, usageError } from '../shared/errors';

import { parseArgs } from './args';
import { buildDigest, type SkillInfo } from './digest';
import type { Deps } from './ports';
import { countWords } from './skill-lint';
import { parseTrace, type Trace } from './trace';

const USAGE =
  'analyze [--file <session.jsonl> | --trace <neutral-trace.json>] [--harness claude-code|copilot] [--target <skill>] [--skill-dir <dir>]';

const TEST_OR_CONFIG = /(\.test\.|_mock\.|eslint\.config|jest\.config|\.d\.ts$)/;
const SCRIPT_EXT = /\.(ts|py|sh)$/;
const ENTRY_DIRS = /(^|\/)scripts\/(src\/)?(adapters\/cli\/)?[^/]+$/;

const basename = (p: string): string => p.split('/').at(-1) ?? p;

// Claude Code names a project folder after the working directory, with separators replaced by dashes.
export const claudeProjectDir = (home: string, cwd: string): string =>
  `${home}/.claude/projects/${cwd.replaceAll(/[^a-zA-Z0-9-]/g, '-')}`;

const readSkillInfo = async (dir: string, deps: Deps): Promise<SkillInfo> => {
  const files = await deps.fs.listFiles(dir);
  return {
    words: countWords(await deps.fs.readText(`${dir}/SKILL.md`)),
    scripts: files
      .filter((p) => SCRIPT_EXT.test(p) && !TEST_OR_CONFIG.test(p) && ENTRY_DIRS.test(`/${p}`))
      .map((p) => basename(p)),
    references: files
      .filter((p) => p.startsWith('references/') || p.startsWith('.assets/'))
      .map((p) => basename(p)),
  };
};

const HARNESSES = ['claude-code', 'copilot'];

// Copilot keeps one folder per session, each holding an events.jsonl.
export const copilotSessionsDir = (home: string): string => `${home}/.copilot/session-state`;

const findLog = async (harness: string, deps: Deps): Promise<{ file?: string; where: string }> =>
  harness === 'copilot'
    ? {
        file: await deps.fs.newestNamed(copilotSessionsDir(deps.home), 'events.jsonl'),
        where: copilotSessionsDir(deps.home),
      }
    : {
        file: await deps.fs.newestJsonl(claudeProjectDir(deps.home, deps.cwd)),
        where: claudeProjectDir(deps.home, deps.cwd),
      };

const loadTrace = async (args: Record<string, string>, deps: Deps): Promise<Trace> => {
  if (args.trace !== undefined) {
    return parseTrace(await deps.fs.readText(args.trace));
  }
  const harness = args.harness ?? 'claude-code';
  if (!HARNESSES.includes(harness)) {
    throw usageError(
      `no packaged adapter for harness "${harness}" (packaged: ${HARNESSES.join(', ')}); write a throwaway adapter that emits the neutral trace and pass it with --trace`,
    );
  }
  const found = await findLog(harness, deps);
  const file = args.file ?? found.file;
  if (file === undefined || !(await deps.fs.exists(file))) {
    throw notFoundError(
      `no session log found${args.file === undefined ? ` in ${found.where}` : `: ${args.file}`}; pass --file <session.jsonl>`,
    );
  }
  return harness === 'copilot'
    ? parseCopilot(deps.fs.lines(file))
    : parseClaudeCode(deps.fs.lines(file));
};

export const runAnalyze = async (argv: readonly string[], deps: Deps): Promise<number> => {
  const args = parseArgs(argv, ['file', 'trace', 'harness', 'target', 'skill-dir'], USAGE);
  const trace = await loadTrace(args, deps);
  const info =
    args['skill-dir'] === undefined ? undefined : await readSkillInfo(args['skill-dir'], deps);
  deps.output.out(`${JSON.stringify(buildDigest(trace, args.target, info), null, 2)}\n`);
  return 0;
};
