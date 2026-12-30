import { parseClaudeCode } from '../adapters/connectors/harness/claude-code';
import { parseCopilot } from '../adapters/connectors/harness/copilot';
import { notFoundError, usageError } from '../shared/errors';

import { parseArgs, printHelpIfRequested } from './args';
import { buildDigest, type SkillInfo } from './digest';
import type { Deps } from './ports';
import { countWords } from './skill-lint';
import { parseTrace, type Trace } from './trace';

const USAGE =
  'analyze [--file <session.jsonl> | --trace <neutral-trace.json>] [--harness claude-code|copilot] [--target <skill>] [--skill-dir <dir>]';

const TEST_OR_CONFIG = /(\.test\.|_mock\.|eslint\.config|jest\.config|\.d\.ts$)/;
const SCRIPT_EXT = /\.(ts|py|sh)$/;
const ENTRY_DIRS = /(^|\/)scripts\/(src\/)?(adapters\/cli\/)?[^/]+$/;

// A flat compiled bundle (agentme-edr-006) has no folders: `scripts/src/adapters/cli/run.ts` becomes
// `scripts_src_adapters_cli_run.ts`, and an embedded dependency adds its `<owner>_` prefix.
const FLAT_ENTRY =
  /^(?:[^/]+?_)?scripts_(?:src_)?(?:adapters_cli_)?(?!(?:src|app|shared|adapters)_)[^/]+\.(?:ts|py|sh)$/;
const FLAT_REFERENCE = /^(?!.*scripts_)(?:[^/]+?_)?(?:references|assets)_[^/]+$/;

const isScript = (p: string): boolean =>
  SCRIPT_EXT.test(p) &&
  !TEST_OR_CONFIG.test(p) &&
  (p.includes('/') ? ENTRY_DIRS.test(`/${p}`) : FLAT_ENTRY.test(p));

const isReference = (p: string): boolean =>
  p.includes('/')
    ? p.startsWith('references/') || p.startsWith('.assets/')
    : FLAT_REFERENCE.test(p);

const basename = (p: string): string => p.split('/').at(-1) ?? p;

// Claude Code names a project folder after the working directory, with separators replaced by dashes.
export const claudeProjectDir = (home: string, cwd: string): string =>
  `${home}/.claude/projects/${cwd.replaceAll(/[^a-zA-Z0-9-]/g, '-')}`;

const readSkillInfo = async (dir: string, deps: Deps): Promise<SkillInfo> => {
  const files = await deps.fs.listFiles(dir);
  return {
    words: countWords(await deps.fs.readText(`${dir}/SKILL.md`)),
    scripts: files.filter((p) => isScript(p)).map((p) => basename(p)),
    references: files.filter((p) => isReference(p)).map((p) => basename(p)),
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
  if (
    printHelpIfRequested(
      argv,
      USAGE,
      deps.output,
      'analyze --target optimize-skill --skill-dir .xdrs/agentme/edrs/principles/skills/optimize-skill',
      'analyze --file ~/.claude/projects/<project>/<session>.jsonl --harness claude-code',
    )
  ) {
    return 0;
  }
  const args = parseArgs(argv, ['file', 'trace', 'harness', 'target', 'skill-dir'], USAGE);
  const trace = await loadTrace(args, deps);
  const info =
    args['skill-dir'] === undefined ? undefined : await readSkillInfo(args['skill-dir'], deps);
  deps.output.out(`${JSON.stringify(buildDigest(trace, args.target, info), null, 2)}\n`);
  return 0;
};
