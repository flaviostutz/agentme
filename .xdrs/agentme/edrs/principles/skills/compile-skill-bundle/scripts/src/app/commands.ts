import path from 'node:path';

import { TOOL_NAME } from '../shared/constants';
import { usageError } from '../shared/errors';

import { checkRepository } from './check';
import { compileBundle } from './compile';
import { buildPlan, repoRootOf, resolveSkillDir } from './plan';
import type { Deps } from './ports';
import { type Report, writeReport } from './report';
import {
  checkReport,
  compileReport,
  planReport,
  statusReport,
  suggestReport,
  verifyReport,
} from './reports';
import { bundleStatus } from './status';
import { suggestMetadata } from './suggest-metadata';
import { verifyBundle } from './verify';

export const USAGE = `Usage: ${TOOL_NAME} <command> [options]

Commands:
  plan <skill-dir>                    Read the sources and report what a bundle would contain; writes nothing
  compile <skill-dir>                 Write the flat bundle, bundling.json and the zip under .tmp/${TOOL_NAME}/<skill>/
  verify <skill-dir> [--skip-install] Check the compiled bundle against its sources; unzips, installs and runs it
  status <skill-dir>                  Compare bundling.json with the current sources and git history
  check [repo-dir]                    Check that every skill's deps-* declarations resolve and cover what a bundle needs
  suggest-metadata [repo-dir]         Propose deps-* values from Instruction links, script imports and lockfiles; writes nothing

Exit codes: 0 success, 1 findings or runtime failure, 2 invalid usage.
`;

type Parsed = { command: string; positional: readonly string[]; flags: ReadonlySet<string> };

const FLAGS: Readonly<Record<string, readonly string[]>> = {
  plan: [],
  compile: [],
  verify: ['--skip-install'],
  status: [],
  check: [],
  'suggest-metadata': [],
};

const parse = (argv: readonly string[]): Parsed => {
  const [command, ...rest] = argv;
  if (!command || !(command in FLAGS))
    throw usageError(
      `${command ? `unknown command "${command}"` : 'a command is required'}\n\n${USAGE}`,
    );
  const flags = rest.filter((arg) => arg.startsWith('--'));
  const unknown = flags.find((flag) => !FLAGS[command].includes(flag));
  if (unknown) throw usageError(`unknown option ${unknown} for ${command}\n\n${USAGE}`);
  return {
    command,
    positional: rest.filter((arg) => !arg.startsWith('--')),
    flags: new Set(flags),
  };
};

const oneArg = (parsed: Parsed, what: string): string => {
  if (parsed.positional.length !== 1)
    throw usageError(`${parsed.command} needs exactly one ${what}\n\n${USAGE}`);
  return parsed.positional[0];
};

const repoArg = (deps: Deps, parsed: Parsed): string => {
  if (parsed.positional.length > 1)
    throw usageError(`${parsed.command} takes at most one repository folder\n\n${USAGE}`);
  return repoRootOf(deps, path.resolve(deps.cwd, parsed.positional[0] ?? '.'));
};

const publish = (deps: Deps, runDir: string, report: Report): void => {
  deps.output.out(writeReport(deps, runDir, report));
  deps.output.out(`\nresults-path: ${runDir}\n`);
};

const runFolder = (deps: Deps, name: string): string =>
  path.join(deps.cwd, '.tmp', TOOL_NAME, name);

const skillCommand = (deps: Deps, parsed: Parsed): number => {
  const skillInput = path.resolve(deps.cwd, oneArg(parsed, 'skill folder'));
  const name = path.basename(resolveSkillDir(deps, skillInput));
  const runDir = runFolder(deps, name);
  if (parsed.command === 'plan') {
    const plan = buildPlan(deps, skillInput);
    publish(deps, runDir, planReport(plan));
    return plan.blockers.length > 0 ? 1 : 0;
  }
  if (parsed.command === 'compile') {
    const result = compileBundle(deps, skillInput, runDir);
    publish(deps, runDir, compileReport(result));
    return result.plan.blockers.length > 0 ? 1 : 0;
  }
  if (parsed.command === 'verify') {
    const result = verifyBundle(deps, skillInput, runDir, parsed.flags.has('--skip-install'));
    publish(deps, runDir, verifyReport(result, name));
    return result.checks.some((check) => check.status === 'fail') ? 1 : 0;
  }
  publish(deps, runDir, statusReport(bundleStatus(deps, skillInput, runDir), name));
  return 0;
};

// Runs one command; the exit code is 0 on success, 1 on findings and 2 on invalid usage (thrown as ExitError).
export const runCompileSkillBundle = (argv: readonly string[], deps: Deps): number => {
  if (argv.includes('--help') || argv.includes('-h')) {
    deps.output.out(USAGE);
    return 0;
  }
  const parsed = parse(argv);
  if (parsed.command === 'check') {
    const repo = repoArg(deps, parsed);
    const result = checkRepository(deps, repo);
    publish(deps, runFolder(deps, 'check'), checkReport(result.skills.length, result.findings));
    return result.findings.length > 0 ? 1 : 0;
  }
  if (parsed.command === 'suggest-metadata') {
    publish(
      deps,
      runFolder(deps, 'suggest-metadata'),
      suggestReport(suggestMetadata(deps, repoArg(deps, parsed))),
    );
    return 0;
  }
  return skillCommand(deps, parsed);
};
