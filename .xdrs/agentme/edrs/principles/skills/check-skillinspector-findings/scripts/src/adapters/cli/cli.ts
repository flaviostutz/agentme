// Command line of check-skillinspector-findings: parses the flags, scans the skills, writes the run folder and
// prints chat.md unchanged (agentme-edr-policy-020). Exit codes: 0 pass, 1 gate or scan failure, 2 usage or halt.
import { mkdir } from 'node:fs/promises';
import path from 'node:path';

import { isDirectory, findSkills, readText, writeText } from '../connectors/local-fs/files';
import { makeCleanCopy, removeCleanCopy } from '../connectors/local-fs/clean-copy';
import { nodeRunner, type RunResult, runScan } from '../connectors/uvx/skillspector';
import { buildFindings } from '../../app/findings';
import { type Fixes, parseFixes } from '../../app/fixes';
import { gateReasons } from '../../app/gate';
import { renderChat, renderReport } from '../../app/report';
import { HaltError, type Ports, type SkillOutcome, scanSkill } from '../../app/scan-skill';
import { FIX_MAX_WORDS, GENERATOR } from '../../shared/constants';
import { isStandardFileError, writeStandardFile } from '../../shared/skill-commons';

export type Io = { out: (text: string) => void; err: (text: string) => void };

export const USAGE = `Usage: ${GENERATOR} <path> [options]

<path> is a skill folder (has SKILL.md) or a folder with skills below it.

Options:
  --run-name <name>        Run folder name in .tmp/${GENERATOR}/ (default: local time YYYYMMDDHHMMSS)
  --fail-on-findings       Exit 1 when a skill has an active high or critical finding
  --fail-on-incomplete     Exit 1 when the coverage of a scan is partial
  --min-coverage <0-100>   Exit 1 when the coverage of a scan is below this percentage
  --osv-db <path>          Use an offline OSV database instead of osv.dev lookups
  --fixes <file>           With --run-name of an earlier run: no new scan; render that run again with
                           the fix text per finding key from this JSON file (up to ${FIX_MAX_WORDS} words each)
  -h, --help               Show this help`;

class UsageError extends Error {
  name = 'UsageError';
}

type Flags = {
  readonly target: string;
  readonly runName?: string;
  readonly failOnFindings: boolean;
  readonly failOnIncomplete: boolean;
  readonly minCoverage?: number;
  readonly osvDb?: string;
  readonly fixes?: string;
};

const VALUE_FLAGS = new Set(['--run-name', '--min-coverage', '--osv-db', '--fixes']);
const BOOLEAN_FLAGS = new Set(['--fail-on-findings', '--fail-on-incomplete']);
const RUN_NAME = /^[A-Za-z0-9._-]+$/;

const parseFlags = (argv: readonly string[]): Flags => {
  const values = new Map<string, string>();
  const booleans = new Set<string>();
  const positional: string[] = [];
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index] ?? '';
    if (VALUE_FLAGS.has(arg)) {
      const value = argv[index + 1];
      if (value === undefined || value.startsWith('--'))
        throw new UsageError(`${arg} needs a value`);
      values.set(arg, value);
      index += 1;
    } else if (BOOLEAN_FLAGS.has(arg)) {
      booleans.add(arg);
    } else if (arg.startsWith('-')) {
      throw new UsageError(`unknown option: ${arg}`);
    } else {
      positional.push(arg);
    }
  }
  if (positional.length !== 1) throw new UsageError('exactly one <path> is required');
  return {
    target: positional[0] ?? '',
    failOnFindings: booleans.has('--fail-on-findings'),
    failOnIncomplete: booleans.has('--fail-on-incomplete'),
    osvDb: values.get('--osv-db'),
    ...checkedValues(values),
  };
};

const checkedValues = (
  values: ReadonlyMap<string, string>,
): Pick<Flags, 'runName' | 'minCoverage' | 'fixes'> => {
  const runName = values.get('--run-name');
  if (runName !== undefined && !RUN_NAME.test(runName)) {
    throw new UsageError('--run-name must match [A-Za-z0-9._-]+');
  }
  const coverage = values.get('--min-coverage');
  const minCoverage = coverage === undefined ? undefined : Number(coverage);
  if (minCoverage !== undefined && !(minCoverage >= 0 && minCoverage <= 100)) {
    throw new UsageError('--min-coverage must be a number from 0 to 100');
  }
  const fixes = values.get('--fixes');
  if (fixes !== undefined && runName === undefined) {
    throw new UsageError('--fixes needs --run-name of the earlier run to render again');
  }
  return { runName, minCoverage, fixes };
};

const pad = (value: number): string => String(value).padStart(2, '0');

const defaultRunName = (now: Date): string =>
  `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}` +
  `${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;

export const defaultPorts: Ports = {
  copySkill: makeCleanCopy,
  removeCopy: removeCleanCopy,
  scan: async (request) => {
    // The scanner refuses to write into a folder that does not exist yet.
    await mkdir(path.dirname(request.outputFile), { recursive: true });
    return runScan(nodeRunner, request, process.env);
  },
  readText,
};

const uniqueNames = (dirs: readonly string[]): { name: string; dir: string }[] => {
  const seen = new Map<string, number>();
  return dirs.map((dir) => {
    const base = path.basename(dir);
    const count = (seen.get(base) ?? 0) + 1;
    seen.set(base, count);
    return { name: count === 1 ? base : `${base}-${count}`, dir };
  });
};

// Scans one skill after another: the scanner is heavy and a halt must stop the run early.
const scanAll = async (
  ports: Ports,
  skills: readonly { name: string; dir: string }[],
  runDir: string,
  osvDb: string | undefined,
): Promise<SkillOutcome[]> =>
  skills.reduce<Promise<SkillOutcome[]>>(
    async (done, skill) => [...(await done), await scanSkill(ports, skill, { runDir, osvDb })],
    Promise.resolve([]),
  );

const loadFixes = async (
  fixesFile: string,
  cwd: string,
  runDir: string,
  ports: Ports,
): Promise<{ ports: Ports; fixes: Fixes }> => {
  if (!(await isDirectory(runDir))) {
    throw new UsageError(`--fixes needs the folder of an earlier run: ${runDir}`);
  }
  const text = await ports.readText(path.resolve(cwd, fixesFile));
  if (text === undefined) throw new UsageError(`${fixesFile} was not found`);
  return {
    fixes: parseFixes(text),
    ports: {
      ...ports,
      scan: async (): Promise<RunResult> => ({ code: 0, stderr: '' }),
    },
  };
};

const execute = async (
  flags: Flags,
  io: Io,
  cwd: string,
  now: Date,
  ports: Ports,
): Promise<number> => {
  const root = path.resolve(cwd, flags.target);
  if (!(await isDirectory(root))) throw new UsageError(`${flags.target} is not a folder`);
  const dirs = await findSkills(root);
  if (dirs.length === 0) throw new UsageError(`no SKILL.md found in or below ${flags.target}`);
  const runName = flags.runName ?? defaultRunName(now);
  const runDir = path.join(cwd, '.tmp', GENERATOR, runName);
  // With --fixes the raw scans of the earlier run are read again, so the scanner does not run twice.
  const reuse =
    flags.fixes === undefined ? undefined : await loadFixes(flags.fixes, cwd, runDir, ports);
  const outcomes = await scanAll(reuse?.ports ?? ports, uniqueNames(dirs), runDir, flags.osvDb);
  const file = buildFindings(outcomes, {
    runId: runName,
    now,
    osvDb: flags.osvDb,
    fixes: reuse?.fixes,
  });
  const paths = {
    root: cwd,
    findings: path.join(runDir, 'findings.json'),
    report: path.join(runDir, 'report.md'),
    chat: path.join(runDir, 'chat.md'),
  };
  await writeStandardFile(paths.findings, file);
  await writeText(paths.report, renderReport(outcomes, file, paths, flags.osvDb));
  const chat = renderChat(outcomes, file, paths, flags.osvDb);
  await writeText(paths.chat, chat);
  io.out(`${chat}\nresults-path: ${runDir}\n`);
  const reasons = gateReasons(outcomes, flags);
  for (const reason of reasons) io.err(`gate: ${reason}\n`);
  return reasons.length === 0 ? 0 : 1;
};

export const run = async (
  argv: readonly string[],
  io: Io,
  cwd: string,
  now: Date = new Date(),
  ports: Ports = defaultPorts,
): Promise<number> => {
  if (argv.includes('--help') || argv.includes('-h')) {
    io.out(`${USAGE}\n`);
    return 0;
  }
  try {
    return await execute(parseFlags(argv), io, cwd, now, ports);
  } catch (error) {
    if (error instanceof UsageError) {
      io.err(`Error: ${error.message}\n${USAGE}\n`);
      return 2;
    }
    if (error instanceof HaltError || isStandardFileError(error)) {
      io.err(`Halt: ${(error as Error).message}\n`);
      return 2;
    }
    io.err(`Error: ${(error as Error).message}\n`);
    return 1;
  }
};
