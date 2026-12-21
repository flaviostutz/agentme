import fs from 'node:fs';
import path from 'node:path';

import { runCli, defaultDeps } from '../adapters/cli/deps';

import { checkRepository } from './check';
import { compileBundle } from './compile';
import { bundleStatus } from './status';
import { suggestMetadata } from './suggest-metadata';
import { type Fakes, type Kit, defaultFakes, makeKit, skillMd, tsMonorepo } from './testkit_mock';
import { verifyBundle } from './verify';

const kits: Kit[] = [];
const kitOf = (files: Record<string, string>, fakes: Fakes = defaultFakes): Kit => {
  const kit = makeKit(files, fakes);
  kits.push(kit);
  return kit;
};
afterAll(() => {
  for (const kit of kits) {
    kit.cleanup();
  }
});

const okRun = { code: 0, stdout: '', stderr: '' };
const runFakes: Fakes = { ...defaultFakes, tsx: () => ({ ...okRun, stdout: 'Usage: x' }) };

const compiled = (fakes: Fakes = runFakes): { kit: Kit; runDir: string; skill: string } => {
  const kit = kitOf(tsMonorepo(), fakes);
  const runDir = path.join(kit.root, 'out');
  const skill = path.join(kit.root, 'skills/main');
  compileBundle(kit.deps, skill, runDir);
  return { kit, runDir, skill };
};

const statusOfCheck = (
  name: string,
  checks: ReturnType<typeof verifyBundle>['checks'],
): string | undefined => checks.find((check) => check.name === name)?.status;

describe('verify', () => {
  it('passes every static check and writes the SKILL.md diff', () => {
    const { kit, runDir, skill } = compiled();
    const result = verifyBundle(kit.deps, skill, runDir, true);
    expect(result.checks.filter((check) => check.status === 'fail')).toEqual([]);
    expect(statusOfCheck('unzipped run', result.checks)).toBe('skipped');
    expect(fs.readFileSync(result.skillDiff ?? '', 'utf8')).toContain(
      'Pre-flight (compiled bundle)',
    );
  });

  it('installs from the unzipped copy and runs each entry point', () => {
    const { kit, runDir, skill } = compiled();
    const result = verifyBundle(kit.deps, skill, runDir, false);
    expect(result.checks.filter((check) => check.status === 'fail')).toEqual([]);
    expect(statusOfCheck('install', result.checks)).toBe('pass');
    expect(statusOfCheck('run scripts_src_cli.ts', result.checks)).toBe('pass');
    expect(statusOfCheck('run libs_commons_src_index.ts', result.checks)).toBeUndefined();
    const ci = kit.calls.find((call) => call.args[0] === 'ci');
    expect(ci?.cwd).not.toContain('/out/');
  });

  it('fails when an entry point cannot load a module', () => {
    const { kit, runDir, skill } = compiled({
      ...defaultFakes,
      tsx: () => ({ code: 1, stdout: '', stderr: "Error: Cannot find module './x'" }),
    });
    const result = verifyBundle(kit.deps, skill, runDir, false);
    expect(statusOfCheck('run scripts_src_cli.ts', result.checks)).toBe('fail');
  });

  it('fails when the install fails or the zip is missing', () => {
    const failingCi: Fakes = {
      ...runFakes,
      npm: (args, cwd) =>
        args[0] === 'ci' ? { code: 1, stdout: '', stderr: 'boom' } : runFakes.npm(args, cwd),
    };
    const { kit, runDir, skill } = compiled(failingCi);
    expect(statusOfCheck('install', verifyBundle(kit.deps, skill, runDir, false).checks)).toBe(
      'fail',
    );
    fs.rmSync(path.join(runDir, 'main.zip'));
    expect(statusOfCheck('unzipped run', verifyBundle(kit.deps, skill, runDir, false).checks)).toBe(
      'fail',
    );
  });

  it('detects edits, extra files, folders and broken links in the bundle', () => {
    const { kit, runDir, skill } = compiled();
    const bundle = path.join(runDir, 'main');
    fs.appendFileSync(path.join(bundle, 'scripts_src_util.ts'), '// tampered\n');
    fs.writeFileSync(path.join(bundle, 'extra.txt'), 'x');
    fs.mkdirSync(path.join(bundle, 'sub'));
    fs.writeFileSync(path.join(bundle, 'sub/a.md'), 'x');
    fs.writeFileSync(path.join(bundle, 'references_guide.md'), '[x](nothing.md)\n');
    fs.writeFileSync(
      path.join(bundle, 'scripts_src_cli.ts'),
      "import { a } from './gone';\nconst x = ;\n",
    );
    const { checks } = verifyBundle(kit.deps, skill, runDir, true);
    for (const name of ['layout', 'hashes', 'source-diff', 'links', 'imports', 'syntax']) {
      expect(statusOfCheck(name, checks)).toBe('fail');
    }
  });

  it('warns when a source changed after the compile', () => {
    const { kit, runDir, skill } = compiled();
    kit.write('skills/main/scripts/src/util.ts', 'export const helper = (): string => "x";\n');
    expect(
      statusOfCheck('source-current', verifyBundle(kit.deps, skill, runDir, true).checks),
    ).toBe('fail');
  });

  it('asks to compile first when there is no bundle', () => {
    const kit = kitOf(tsMonorepo());
    expect(() =>
      verifyBundle(kit.deps, path.join(kit.root, 'skills/main'), path.join(kit.root, 'none'), true),
    ).toThrow(/run compile first/);
  });
});

describe('status', () => {
  it('is up to date right after compiling', () => {
    const { kit, runDir, skill } = compiled();
    const status = bundleStatus(kit.deps, skill, runDir);
    expect(status).toMatchObject({
      upToDate: true,
      changedSources: [],
      tamperedTargets: [],
      gitChanged: [],
    });
    expect(status.compiledCommit).toBe(status.headCommit);
  });

  it('reports changed, deleted and committed sources and edited bundle files', () => {
    const { kit, runDir, skill } = compiled();
    kit.write('skills/main/scripts/src/util.ts', 'export const helper = (): string => "x";\n');
    fs.rmSync(path.join(kit.root, 'skills/dep/scripts/src/depcli.ts'));
    kit.commit('change');
    fs.appendFileSync(path.join(runDir, 'main/references_guide.md'), 'edit');
    const status = bundleStatus(kit.deps, skill, runDir);
    expect(status.upToDate).toBe(false);
    expect(status.changedSources.map((item) => [item.source, item.reason])).toEqual([
      ['skills/dep/scripts/src/depcli.ts', 'deleted or moved'],
      ['skills/main/scripts/src/util.ts', 'content changed'],
    ]);
    expect(status.tamperedTargets).toEqual(['references_guide.md']);
    expect(status.gitChanged).toContain('skills/main/scripts/src/util.ts');
    expect(status.compiledCommit).not.toBe(status.headCommit);
  });

  it('asks to compile first when there is no bundle', () => {
    const kit = kitOf(tsMonorepo());
    expect(() =>
      bundleStatus(kit.deps, path.join(kit.root, 'skills/main'), path.join(kit.root, 'none')),
    ).toThrow(/run compile first/);
  });
});

const repoWithProblems = (): Record<string, string> => ({
  'skills/good/SKILL.md': skillMd('good', {
    'script-deps': '../lib/index.ts',
    'binary-deps': 'gh>=2',
  }),
  'skills/lib/SKILL.md': skillMd('lib'),
  'skills/lib/index.ts': 'export {};\n',
  'skills/good/Makefile': 'build:\n\ttrue\n',
  'skills/bad/SKILL.md': skillMd(
    'bad',
    {
      'skill-deps': '../missing/SKILL.md',
      'script-deps': '../lib/other.ts',
      'binary-deps': 'gh >= 2',
    },
    'See [good](../good/SKILL.md) and [ref](../lib/index.ts).\n\n```bash\ngh pr list\njq .\n```\n',
  ),
  'skills/bad/scripts/a.ts': "import { x } from '../../lib/index';\nexport const a = x;\n",
  'skills/bad/Makefile': 'DEPS := ../lib\nSCRIPT_DEPS := ../lib\n',
  '_core/skills/ignored/SKILL.md': skillMd('ignored', { 'skill-deps': '../nope/SKILL.md' }),
});

describe('check', () => {
  it('reports dependency declaration problems per skill and ignores _core', () => {
    const kit = kitOf(repoWithProblems());
    const result = checkRepository(kit.deps, kit.root);
    expect(result.skills.map((dir) => path.basename(dir)).sort()).toEqual(['bad', 'good', 'lib']);
    const messages = result.findings
      .filter((item) => item.skill === 'bad')
      .map((item) => item.message);
    expect(messages).toEqual(
      expect.arrayContaining([
        expect.stringContaining('invalid binary-deps entry'),
        expect.stringContaining('skill-deps entry ../missing/SKILL.md is not an existing SKILL.md'),
        expect.stringContaining('script-deps entry ../lib/other.ts is not an existing index'),
        expect.stringContaining(
          '../good/SKILL.md links to a skill that is not listed in skill-deps',
        ),
        expect.stringContaining('../lib/index.ts points to a file of another skill'),
        expect.stringContaining('DEPS must be derived'),
      ]),
    );
    expect(result.findings.filter((item) => item.skill === 'good')).toEqual([]);
  });

  it('accepts imports of a listed script-dep index', () => {
    const kit = kitOf({
      'skills/a/SKILL.md': skillMd('a', { 'script-deps': '../lib/index.ts' }),
      'skills/a/scripts/a.ts': "import { x } from '../../lib/index';\nexport const a = x;\n",
      'skills/lib/SKILL.md': skillMd('lib'),
      'skills/lib/index.ts': 'export const x = 1;\n',
    });
    expect(checkRepository(kit.deps, kit.root).findings).toEqual([]);
  });

  it('flags a skill without frontmatter', () => {
    const kit = kitOf({ 'skills/a/SKILL.md': '# no frontmatter\n' });
    expect(checkRepository(kit.deps, kit.root).findings).toEqual([
      { skill: 'a', file: 'skills/a/SKILL.md', message: 'missing frontmatter' },
    ]);
  });
});

describe('suggest-metadata', () => {
  const files = (): Record<string, string> => ({
    'skills/a/SKILL.md': skillMd(
      'a',
      {},
      'See [b](../b/SKILL.md).\n\n```bash\ngh pr list\ncd x\nnpx tsx y.ts\n```\n',
    ),
    'skills/a/Makefile': 'DEPS := ../b\nSCRIPT_DEPS := ../lib\n',
    'skills/b/SKILL.md': skillMd('b'),
    'skills/lib/SKILL.md': skillMd('lib'),
    'skills/lib/scripts/src/index.ts': 'export {};\n',
  });

  it('suggests without writing by default', () => {
    const kit = kitOf(files());
    const before = kit.read('skills/a/SKILL.md');
    const suggestion = suggestMetadata(kit.deps, kit.root, false).find(
      (item) => item.skill === 'a',
    );
    expect(suggestion).toMatchObject({
      skillDeps: ['../b/SKILL.md'],
      scriptDeps: ['../lib/scripts/src/index.ts'],
      linkedSkills: [],
      binaryCandidates: ['gh'],
      written: false,
    });
    expect(kit.read('skills/a/SKILL.md')).toBe(before);
  });

  it('writes only the Makefile-derived keys with --write and is idempotent', () => {
    const kit = kitOf(files());
    suggestMetadata(kit.deps, kit.root, true);
    const written = kit.read('skills/a/SKILL.md');
    expect(written).toContain('  skill-deps: "../b/SKILL.md"');
    expect(written).toContain('  script-deps: "../lib/scripts/src/index.ts"');
    expect(written).not.toContain('binary-deps');
    const again = suggestMetadata(kit.deps, kit.root, true).find((item) => item.skill === 'a');
    expect(again?.written).toBe(false);
    expect(kit.read('skills/a/SKILL.md')).toBe(written);
  });

  it('lists prose-linked skills that are not declared', () => {
    const kit = kitOf({
      'skills/a/SKILL.md': skillMd('a', {}, 'See [b](../b/SKILL.md).\n'),
      'skills/b/SKILL.md': skillMd('b'),
    });
    const found = suggestMetadata(kit.deps, kit.root, false).find((item) => item.skill === 'a');
    expect(found?.linkedSkills).toEqual(['../b/SKILL.md']);
  });
});

describe('cli', () => {
  const run = (kit: Kit, ...argv: string[]): number => runCli(argv, kit.deps);

  it('exits 2 with usage for missing or unknown commands and options', () => {
    const kit = kitOf({});
    expect(run(kit)).toBe(2);
    expect(kit.stderr.join('')).toContain('a command is required');
    expect(run(kit, 'nope')).toBe(2);
    expect(run(kit, 'plan')).toBe(2);
    expect(run(kit, 'plan', 'a', 'b')).toBe(2);
    expect(run(kit, 'plan', 'a', '--write')).toBe(2);
    expect(run(kit, 'check', 'a', 'b')).toBe(2);
    expect(kit.stderr.join('')).toContain('Usage: compile-skill-bundle');
  });

  it('prints chat.md followed by results-path for every skill command', () => {
    const kit = kitOf(tsMonorepo(), runFakes);
    expect(run(kit, 'plan', 'skills/main')).toBe(0);
    expect(run(kit, 'compile', 'skills/main')).toBe(0);
    expect(run(kit, 'verify', 'skills/main', '--skip-install')).toBe(0);
    expect(run(kit, 'status', 'skills/main')).toBe(0);
    const out = kit.stdout.join('');
    expect(out).toContain('# Plan: main');
    expect(out).toContain('# Compiled: main');
    expect(out).toContain('# Verify: main');
    expect(out).toContain('# Status: main');
    const runDir = path.join(kit.root, '.tmp/compile-skill-bundle/main');
    expect(out).toContain(`results-path: ${runDir}\n`);
    expect(fs.existsSync(path.join(runDir, 'main.zip'))).toBe(true);
    expect(fs.existsSync(path.join(runDir, 'report.md'))).toBe(true);
  });

  it('exits 1 when compile finds blockers and when verify fails', () => {
    const kit = kitOf({ 'skills/main/SKILL.md': skillMd('main', {}, 'See [x](missing.md).\n') });
    expect(run(kit, 'plan', 'skills/main')).toBe(1);
    expect(run(kit, 'compile', 'skills/main')).toBe(1);
    expect(kit.stdout.join('')).toContain('Compile blocked');
    expect(run(kit, 'verify', 'skills/main')).toBe(2);
  });

  it('exits 1 when check finds problems and 0 otherwise', () => {
    const bad = kitOf(repoWithProblems());
    expect(run(bad, 'check')).toBe(1);
    expect(bad.stdout.join('')).toContain('findings');
    const good = kitOf({ 'skills/a/SKILL.md': skillMd('a') });
    expect(run(good, 'check')).toBe(0);
  });

  it('runs suggest-metadata with and without --write', () => {
    const kit = kitOf({
      'skills/a/SKILL.md': skillMd('a'),
      'skills/a/Makefile': 'DEPS := ../b\n',
      'skills/b/SKILL.md': skillMd('b'),
    });
    expect(run(kit, 'suggest-metadata')).toBe(0);
    expect(kit.stdout.join('')).toContain('dry run');
    expect(run(kit, 'suggest-metadata', '--write')).toBe(0);
    expect(kit.read('skills/a/SKILL.md')).toContain('skill-deps: "../b/SKILL.md"');
  });

  it('reports unexpected failures with exit code 1', () => {
    const kit = kitOf({});
    const failing = {
      ...kit.deps,
      fs: {
        ...kit.deps.fs,
        real: () => {
          throw new Error('disk gone');
        },
      },
    };
    expect(runCli(['plan', 'x'], failing)).toBe(2);
    kit.write('skills/a/SKILL.md', skillMd('a'));
    expect(runCli(['plan', 'skills/a'], failing)).toBe(1);
    expect(kit.stderr.join('')).toContain('Error: disk gone');
  });

  it('builds the default dependencies', () => {
    const deps = defaultDeps();
    expect(deps.cwd).toBe(process.cwd());
    expect(deps.now()).toBeInstanceOf(Date);
    expect(typeof deps.fs.readText).toBe('function');
  });
});
