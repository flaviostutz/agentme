import path from 'node:path';

import { BUNDLING_FILE, SKILL_FILE } from '../shared/constants';
import { usageError } from '../shared/errors';
import { sha256 } from '../shared/hash';

import { type Bundling, type BundledFile, readBundling } from './bundling';
import { revertEdits } from './edits';
import { scanMarkdown } from './md-refs';
import { parseHref } from './plan-md';
import { preflightProblems } from './preflight';
import { resolveSkillDir } from './plan';
import type { Deps } from './ports';
import { scanPython } from './py-scan';
import { resolveTsSpecifier, scanTs } from './ts-scan';

export type Check = { name: string; status: 'pass' | 'fail' | 'skipped'; detail: string };

export type VerifyResult = {
  checks: readonly Check[];
  // Path of the unified diff of the primary SKILL.md, the only file the LLM may review.
  skillDiff: string | undefined;
  bundling: Bundling;
};

const BAD_OUTPUT =
  /Cannot find module|ERR_MODULE_NOT_FOUND|SyntaxError|ModuleNotFoundError|ImportError|No module named/;
const TS_FILE = /\.(ts|tsx|js|mjs|cjs)$/;

const result = (name: string, problems: readonly string[], passDetail: string): Check =>
  problems.length === 0
    ? { name, status: 'pass', detail: passDetail }
    : { name, status: 'fail', detail: problems.join('; ') };

const textOf = (deps: Deps, bundleDir: string, file: BundledFile): string | undefined =>
  file.edits.length > 0 || /\.(md|ts|tsx|js|mjs|cjs|py)$/.test(file.target)
    ? deps.fs.readText(path.join(bundleDir, file.target))
    : undefined;

const layoutCheck = (deps: Deps, bundleDir: string, bundling: Bundling): Check => {
  const present = deps.fs.listFiles(bundleDir).map((file) => path.relative(bundleDir, file));
  const expected = new Set([
    ...bundling.files.map((file) => file.target),
    ...bundling.generated.map((file) => file.target),
    BUNDLING_FILE,
  ]);
  const problems = [
    ...present
      .filter((name) => name.includes(path.sep))
      .map((name) => `${name} is inside a folder`),
    ...present
      .filter((name) => !expected.has(name) && !name.includes(path.sep))
      .map((name) => `${name} is not listed in bundling.json`),
    ...[...expected].filter((name) => !present.includes(name)).map((name) => `${name} is missing`),
    ...(expected.has(SKILL_FILE) ? [] : ['SKILL.md is missing']),
  ];
  return result(
    'layout',
    problems,
    `${present.length} files, no folders, all listed in bundling.json`,
  );
};

const hashCheck = (deps: Deps, bundleDir: string, bundling: Bundling): Check => {
  const entries = [
    ...bundling.files.map((file) => [file.target, file.targetSha256] as const),
    ...bundling.generated.map((file) => [file.target, file.targetSha256] as const),
  ];
  const problems = entries.filter(([target, hash]) => {
    const file = path.join(bundleDir, target);
    return deps.fs.kind(file) !== 'file' || sha256(deps.fs.readBytes(file)) !== hash;
  });
  return result(
    'hashes',
    problems.map(([target]) => `${target} changed after compile`),
    `${entries.length} files match bundling.json`,
  );
};

// Reverting every recorded edit must give back the source bytes: no unrecorded change can hide in the bundle.
const revertCheck = (deps: Deps, bundleDir: string, bundling: Bundling): Check => {
  const problems = bundling.files.flatMap((file) => {
    const text = textOf(deps, bundleDir, file);
    if (text === undefined)
      return file.targetSha256 === file.sha256 ? [] : [`${file.target} differs from its source`];
    const broken = file.edits.filter(
      (edit) => text.slice(edit.targetStart, edit.targetEnd) !== edit.after,
    );
    if (broken.length > 0)
      return [`${file.target}: ${broken.length} recorded edits do not match the compiled text`];
    return sha256(revertEdits(text, file.edits)) === file.sha256
      ? []
      : [`${file.target} has changes that are not recorded as edits`];
  });
  const edits = bundling.files.reduce((sum, file) => sum + file.edits.length, 0);
  return result(
    'source-diff',
    problems,
    `every file equals its source modulo ${edits} recorded edits`,
  );
};

const driftCheck = (deps: Deps, bundling: Bundling): Check => {
  const repo = bundling.repositories[0]?.path ?? '';
  const problems = bundling.files.filter((file) => {
    const source = path.join(repo, file.source);
    return deps.fs.kind(source) !== 'file' || sha256(deps.fs.readBytes(source)) !== file.sha256;
  });
  return result(
    'source-current',
    problems.map((file) => `${file.source} changed since compile`),
    'sources are unchanged since compile',
  );
};

const preflightCheck = (deps: Deps, bundleDir: string, bundling: Bundling): Check => {
  const skill = path.join(bundleDir, SKILL_FILE);
  const problems =
    deps.fs.kind(skill) === 'file'
      ? preflightProblems(
          deps.fs.readText(skill),
          bundling.preflight.binaries.map((binary) => binary.command),
        )
      : [];
  return result('preflight', problems, 'the Pre-flight lists every command, one item each');
};

const linkCheck = (deps: Deps, bundleDir: string, bundling: Bundling): Check => {
  const problems = bundling.files
    .filter((file) => file.target.endsWith('.md'))
    .flatMap((file) =>
      scanMarkdown(deps.fs.readText(path.join(bundleDir, file.target))).links.flatMap((link) => {
        const parsed = parseHref(link.href);
        if (!parsed) return [];
        return deps.fs.kind(path.join(bundleDir, parsed.path)) === 'file' &&
          !parsed.path.includes('/')
          ? []
          : [`${file.target} links to ${link.href}`];
      }),
    );
  return result('links', problems, 'every link resolves to a file in the folder');
};

const importCheck = (deps: Deps, bundleDir: string, bundling: Bundling): Check => {
  const problems = bundling.files.flatMap((file) => {
    const full = path.join(bundleDir, file.target);
    if (/\.(ts|tsx|js|mjs|cjs)$/.test(file.target)) {
      const scan = scanTs(deps.fs.readText(full), full);
      const unresolved = scan.refs.filter(
        (ref) =>
          ref.kind === 'import' &&
          ref.specifier.startsWith('.') &&
          !resolveTsSpecifier(deps.fs, full, ref.specifier),
      );
      return [
        ...scan.blockers.map((message) => `${file.target} ${message}`),
        ...unresolved.map(
          (ref) => `${file.target} imports ${ref.specifier}, which is not in the folder`,
        ),
      ];
    }
    if (file.target.endsWith('.py')) {
      const scan = scanPython(deps.run, full);
      if ('error' in scan) return [`${file.target}: ${scan.error}`];
      return scan.imports
        .filter((node) => node.level > 0)
        .map((node) => `${file.target} line ${node.line} keeps a relative import`);
    }
    return [];
  });
  return result('imports', problems, 'every import resolves inside the folder');
};

const syntaxCheck = (deps: Deps, bundleDir: string, bundling: Bundling): Check => {
  const problems = bundling.files.flatMap((file) => {
    const full = path.join(bundleDir, file.target);
    if (TS_FILE.test(file.target))
      return scanTs(deps.fs.readText(full), full).syntaxErrors.map(
        (message) => `${file.target}: ${message}`,
      );
    if (!file.target.endsWith('.py')) return [];
    const scan = scanPython(deps.run, full);
    return 'error' in scan ? [`${file.target}: ${scan.error}`] : [];
  });
  return result('syntax', problems, 'TypeScript and Python files parse');
};

const entryPoints = (bundling: Bundling): readonly string[] => {
  const libraries = new Set(
    bundling.files.filter((file) => file.role === 'script-dep').map((file) => file.target),
  );
  return bundling.files
    .filter((file) => file.target === SKILL_FILE)
    .flatMap((file) =>
      file.edits
        .filter((edit) => edit.kind === 'path-mention' && TS_FILE.test(edit.after))
        .map((edit) => edit.after),
    )
    .filter((name, index, all) => !libraries.has(name) && all.indexOf(name) === index);
};

const execution = (deps: Deps, copy: string, bundling: Bundling): readonly Check[] => {
  const node = bundling.manifests.node !== null;
  const { python } = bundling.manifests;
  const installed = node
    ? deps.run.run('npm', ['ci', '--ignore-scripts', '--no-audit', '--no-fund'], copy)
    : undefined;
  const nodeChecks: readonly Check[] = installed
    ? [
        installed.code === 0
          ? { name: 'install', status: 'pass', detail: 'npm ci works from the unzipped copy' }
          : {
              name: 'install',
              status: 'fail',
              detail: `npm ci failed: ${installed.stderr.trim().slice(0, 300)}`,
            },
      ]
    : [];
  const runs = installed?.code === 0 ? entryPoints(bundling) : [];
  const nodeRuns = runs.map((entry): Check => {
    const run = deps.run.run(
      path.join(copy, 'node_modules', '.bin', 'tsx'),
      [entry, '--help'],
      copy,
      120_000,
    );
    const output = `${run.stdout}${run.stderr}`;
    return BAD_OUTPUT.test(output) || run.code === 127
      ? { name: `run ${entry}`, status: 'fail', detail: output.trim().slice(0, 300) }
      : {
          name: `run ${entry}`,
          status: 'pass',
          detail: `starts without module or syntax errors (exit ${run.code})`,
        };
  });
  const pythonRuns = Object.keys(python?.scripts ?? {}).map((command): Check => {
    const run = deps.run.run('uvx', ['--from', copy, command, '--help'], copy, 300_000);
    const output = `${run.stdout}${run.stderr}`;
    return BAD_OUTPUT.test(output) || run.code === 127
      ? { name: `run ${command}`, status: 'fail', detail: output.trim().slice(0, 300) }
      : {
          name: `run ${command}`,
          status: 'pass',
          detail: `starts without module or syntax errors (exit ${run.code})`,
        };
  });
  return [...nodeChecks, ...nodeRuns, ...pythonRuns];
};

const runInCopy = (
  deps: Deps,
  zipFile: string,
  name: string,
  bundling: Bundling,
): readonly Check[] => {
  if (deps.fs.kind(zipFile) !== 'file')
    return [
      { name: 'unzipped run', status: 'fail', detail: `${path.basename(zipFile)} is missing` },
    ];
  const temp = deps.fs.tempDir('compile-skill-bundle-verify-');
  try {
    const unzip = deps.run.run('unzip', ['-q', zipFile, '-d', temp], temp);
    if (unzip.code !== 0)
      return [
        { name: 'unzipped run', status: 'fail', detail: `unzip failed: ${unzip.stderr.trim()}` },
      ];
    return execution(deps, path.join(temp, name), bundling);
  } finally {
    deps.fs.remove(temp);
  }
};

const writeSkillDiff = (
  deps: Deps,
  runDir: string,
  bundleDir: string,
  bundling: Bundling,
): string | undefined => {
  const primary = bundling.files.find((file) => file.target === SKILL_FILE);
  const repo = bundling.repositories[0]?.path;
  if (!primary || !repo) return undefined;
  const diff = deps.run.run(
    'diff',
    ['-u', path.join(repo, primary.source), path.join(bundleDir, SKILL_FILE)],
    runDir,
  );
  const target = path.join(runDir, 'SKILL.md.diff');
  deps.fs.writeFile(target, diff.stdout);
  return target;
};

// Static, syntax, mechanical-diff and unzipped-run checks of agentme-edr-006 rule 10.
export const verifyBundle = (
  deps: Deps,
  skillInput: string,
  runDir: string,
  skipInstall: boolean,
): VerifyResult => {
  const name = path.basename(resolveSkillDir(deps, skillInput));
  const bundleDir = path.join(runDir, name);
  const bundling = readBundling(deps, bundleDir);
  if (!bundling) throw usageError(`no bundle at ${bundleDir}: run compile first`);
  const static_ = [
    layoutCheck(deps, bundleDir, bundling),
    hashCheck(deps, bundleDir, bundling),
    revertCheck(deps, bundleDir, bundling),
    driftCheck(deps, bundling),
    preflightCheck(deps, bundleDir, bundling),
    linkCheck(deps, bundleDir, bundling),
    importCheck(deps, bundleDir, bundling),
    syntaxCheck(deps, bundleDir, bundling),
  ];
  const runs: readonly Check[] = skipInstall
    ? [
        {
          name: 'unzipped run',
          status: 'skipped',
          detail: '--skip-install: no install or entry point run',
        },
      ]
    : runInCopy(deps, path.join(runDir, `${name}.zip`), name, bundling);
  return {
    checks: [...static_, ...runs],
    skillDiff: writeSkillDiff(deps, runDir, bundleDir, bundling),
    bundling,
  };
};
