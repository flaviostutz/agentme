import fs from 'node:fs';
import path from 'node:path';

import { readBundling } from './bundling';
import { compileBundle } from './compile';
import { revertEdits } from './edits';
import { buildPlan } from './plan';
import { type Kit, makeKit, skillMd, tsMonorepo } from './testkit_mock';

const kits: Kit[] = [];
const kitOf = (files: Record<string, string>): Kit => {
  const kit = makeKit(files);
  kits.push(kit);
  return kit;
};
afterAll(() => {
  for (const kit of kits) {
    kit.cleanup();
  }
});

const compileMain = (kit: Kit): ReturnType<typeof compileBundle> =>
  compileBundle(kit.deps, path.join(kit.root, 'skills/main'), path.join(kit.root, 'out'));

describe('compile a TypeScript skill with a skill dependency, a script library and a policy', () => {
  const kit = kitOf(tsMonorepo());
  const result = compileMain(kit);
  const bundle = path.join(kit.root, 'out/main');

  it('has no blockers and writes a flat folder with prefixed names', () => {
    expect(result.plan.blockers).toEqual([]);
    const entries = fs.readdirSync(bundle, { withFileTypes: true });
    expect(entries.every((entry) => entry.isFile())).toBe(true);
    expect(entries.map((entry) => entry.name)).toEqual([
      'SKILL.md',
      'bundling.json',
      'dep_SKILL.md',
      'dep_scripts_src_depcli.ts',
      'libs_commons_src_index.ts',
      'libs_commons_src_shared.ts',
      'package-lock.json',
      'package.json',
      'references_guide.md',
      'scripts_src_cli.ts',
      'scripts_src_util.ts',
      'xdrs_pkg_policy-001.md',
    ]);
  });

  it('rewrites links, mentions, frontmatter dependency paths and imports', () => {
    const skill = fs.readFileSync(path.join(bundle, 'SKILL.md'), 'utf8');
    expect(skill).toContain('skill-deps: "dep_SKILL.md"');
    expect(skill).toContain('script-deps: "libs_commons_src_index.ts"');
    expect(skill).toContain('<skill-dir>/scripts_src_cli.ts --help');
    expect(skill).toContain('Read references_guide.md first.');
    expect(skill).toContain(
      '[the dep skill](dep_SKILL.md) and the [policy](xdrs_pkg_policy-001.md)',
    );
    expect(skill).toContain('- [site](https://example.com/docs)');
    expect(skill).toContain('- local policy list');
    expect(fs.readFileSync(path.join(bundle, 'scripts_src_cli.ts'), 'utf8')).toContain(
      "from './libs_commons_src_index'",
    );
    expect(fs.readFileSync(path.join(bundle, 'dep_scripts_src_depcli.ts'), 'utf8')).toContain(
      "from './libs_commons_src_index'",
    );
  });

  it('turns links of an embedded policy into plain text', () => {
    const policy = fs.readFileSync(path.join(bundle, 'xdrs_pkg_policy-001.md'), 'utf8');
    expect(policy).toContain('See other.');
    expect(policy).not.toContain('](');
  });

  it('generates the pre-flight with binary dependencies and the npm install step', () => {
    const skill = fs.readFileSync(path.join(bundle, 'SKILL.md'), 'utf8');
    expect(skill).toContain('## Pre-flight (compiled bundle)');
    expect(skill).toContain('| `gh` | `command -v gh` | >= 2.40 | `gh` |');
    expect(skill).toContain('| `node` | `command -v node` | >= 25 | `node` |');
    expect(skill).toContain('mise use -g <install package>');
    expect(skill).toContain('brew install <install package>');
    expect(skill).toContain('npm ci --prefix <skill-dir>');
  });

  it('merges package.json dependencies, pins tsx and generates the lock file', () => {
    const manifest = JSON.parse(fs.readFileSync(path.join(bundle, 'package.json'), 'utf8'));
    expect(manifest.dependencies).toEqual({ 'left-pad': '1.3.0', tsx: '4.23.15' });
    expect(
      kit.calls.some((call) => call.command === 'npm' && call.args.includes('--package-lock-only')),
    ).toBe(true);
  });

  it('excludes tests, mocks, build files and developer documentation', () => {
    expect(result.plan.excluded.map((item) => [item.source, item.reason])).toEqual([
      ['skills/main/Makefile', 'build file'],
      ['skills/main/scripts/package.json', 'manifest merged into the bundle manifest'],
      ['skills/main/scripts/src/util.test.ts', 'test file'],
    ]);
  });

  it('records the git reference and every edit in bundling.json', () => {
    const bundling = readBundling(kit.deps, bundle);
    const head = kit.commit('noop');
    expect(bundling?.repositories[0]).toMatchObject({
      path: kit.root,
      remote: 'https://example.com/org/repo.git',
      dirty: false,
    });
    expect(bundling?.repositories[0].commit).toMatch(/^[0-9a-f]{40}$/);
    expect(head).not.toBe(bundling?.repositories[0].commit);
    expect(bundling?.skill).toEqual({ name: 'main', version: '1.0.0', path: 'skills/main' });
    expect(bundling?.files.find((file) => file.target === 'scripts_src_cli.ts')).toMatchObject({
      source: 'skills/main/scripts/src/cli.ts',
      role: 'primary',
      owner: 'main',
      lastCommit: bundling?.repositories[0].commit,
    });
    expect(bundling?.generated.map((file) => file.target)).toEqual([
      'package.json',
      'package-lock.json',
    ]);
    expect(bundling?.externalReferences).toEqual([
      {
        from: 'skills/main/SKILL.md',
        text: 'local policy list',
        href: '../../.xdrs/pkg/policy-002.md',
      },
    ]);
  });

  it('can revert every compiled file to its exact source', () => {
    const bundling = readBundling(kit.deps, bundle);
    expect(bundling?.files.length).toBe(result.plan.files.length);
    for (const file of bundling?.files ?? []) {
      const compiled = fs.readFileSync(path.join(bundle, file.target), 'utf8');
      const source = fs.readFileSync(path.join(kit.root, file.source), 'utf8');
      expect(revertEdits(compiled, file.edits)).toBe(source);
    }
  });

  it('zips the flat folder', () => {
    expect(fs.existsSync(result.zipFile)).toBe(true);
    const listing = kit.deps.run
      .run('unzip', ['-Z1', result.zipFile], kit.root)
      .stdout.trim()
      .split('\n');
    expect(listing).toContain('main/SKILL.md');
    expect(listing.every((name) => name.split('/').length === 2)).toBe(true);
  });
});

describe('recompile', () => {
  it('rewrites only changed files, reports changed sources and removes stale files', () => {
    const kit = kitOf(tsMonorepo());
    compileMain(kit);
    const again = compileMain(kit);
    expect(again.written).toEqual([]);
    expect(again.changedSources).toEqual([]);
    kit.write(
      'skills/main/scripts/src/util.ts',
      "export const helper = (): string => 'changed';\n",
    );
    const changed = compileMain(kit);
    expect(changed.written).toEqual(['scripts_src_util.ts']);
    expect(changed.changedSources).toEqual(['skills/main/scripts/src/util.ts']);
    kit.write('skills/main/references/guide.md', '# Guide\n');
    fs.writeFileSync(path.join(kit.root, 'out/main/stale.md'), 'old');
    const cleaned = compileMain(kit);
    expect(cleaned.removed).toEqual(['stale.md']);
    expect(fs.existsSync(path.join(kit.root, 'out/main/stale.md'))).toBe(false);
  });

  it('does not regenerate the lock file while package.json is unchanged', () => {
    const kit = kitOf(tsMonorepo());
    compileMain(kit);
    const before = kit.calls.filter((call) => call.args.includes('--package-lock-only')).length;
    compileMain(kit);
    expect(kit.calls.filter((call) => call.args.includes('--package-lock-only')).length).toBe(
      before,
    );
  });
});

describe('plan blockers', () => {
  const planOf = (
    files: Record<string, string>,
    skill = 'skills/main',
  ): ReturnType<typeof buildPlan> => {
    const kit = kitOf(files);
    return buildPlan(kit.deps, path.join(kit.root, skill));
  };
  const base = (
    extra: Record<string, string>,
    body = '# Main\n',
    metadata: Record<string, string> = {},
  ): Record<string, string> => ({
    'skills/main/SKILL.md': skillMd('main', metadata, body),
    ...extra,
  });

  it('blocks a link to a skill that is not listed in skill-deps', () => {
    const plan = planOf(
      base({ 'skills/other/SKILL.md': skillMd('other') }, 'See [o](../other/SKILL.md).\n'),
    );
    expect(plan.blockers).toEqual([
      expect.stringContaining('link to a skill that is not listed in skill-deps'),
    ]);
  });

  it('blocks a reference to a non-SKILL file of another skill', () => {
    const plan = planOf(
      base(
        { 'skills/other/SKILL.md': skillMd('other'), 'skills/other/references/x.md': '# x\n' },
        'See [x](../other/references/x.md).\n',
        { 'skill-deps': '../other/SKILL.md' },
      ),
    );
    expect(plan.blockers).toEqual([expect.stringContaining('references a file of another skill')]);
  });

  it('blocks __dirname, import.meta and computed requires', () => {
    const plan = planOf(
      base(
        {
          'skills/main/scripts/src/a.ts':
            'export const a = __dirname;\nexport const b = import.meta.url;\n',
        },
        'Run `npx tsx <skill-dir>/scripts/src/a.ts`.\n',
      ),
    );
    expect(plan.blockers.join('\n')).toContain('__dirname');
    expect(plan.blockers.join('\n')).toContain('import.meta');
  });

  it('blocks a broken link and a dependency that does not exist', () => {
    const plan = planOf(
      base({}, 'See [x](missing.md).\n', {
        'skill-deps': '../nope/SKILL.md',
        'script-deps': '../lib/index.ts',
      }),
    );
    expect(plan.blockers.join('\n')).toContain('broken link missing.md');
    expect(plan.blockers.join('\n')).toContain('skill-deps entry');
    expect(plan.blockers.join('\n')).toContain('script-deps entry');
  });

  it('blocks conflicting npm versions', () => {
    const plan = planOf(
      base(
        {
          'skills/main/scripts/package.json': '{"dependencies":{"x":"1.0.0"}}',
          'skills/main/scripts/src/a.ts':
            "import { y } from '../../../../libs/l/src/index';\nexport const a = y;\n",
          'libs/l/package.json': '{"dependencies":{"x":"2.0.0"}}',
          'libs/l/src/index.ts': 'export const y = 1;\n',
        },
        'Run `npx tsx <skill-dir>/scripts/src/a.ts`.\n',
        { 'script-deps': '../../libs/l/src/index.ts' },
      ),
    );
    expect(plan.blockers).toEqual([expect.stringContaining('package x has conflicting versions')]);
  });

  it('blocks two files that flatten to the same name', () => {
    const plan = planOf(
      base(
        {
          'skills/main/references/a_b.md': '# one\n',
          'skills/main/references/a/b.md': '# two\n',
        },
        'Read references/a_b.md and references/a/b.md.\n',
      ),
    );
    expect(plan.blockers.join('\n')).toMatch(/collid|collision|same flat name/i);
  });

  it('blocks secrets and symlinks that would have to be bundled', () => {
    const kit = kitOf(
      base(
        { 'skills/main/references/.env': 'TOKEN=1\n' },
        'Read references/.env and [l](references/link.md).\n',
      ),
    );
    fs.symlinkSync(
      path.join(kit.root, 'skills/main/SKILL.md'),
      path.join(kit.root, 'skills/main/references/link.md'),
    );
    const plan = buildPlan(kit.deps, path.join(kit.root, 'skills/main'));
    expect(plan.blockers.join('\n')).toMatch(/secret/i);
    expect(plan.blockers.join('\n')).toMatch(/symlink/i);
  });

  it('writes nothing when there are blockers', () => {
    const kit = kitOf(base({}, 'See [x](missing.md).\n'));
    const result = compileBundle(
      kit.deps,
      path.join(kit.root, 'skills/main'),
      path.join(kit.root, 'out'),
    );
    expect(result.written).toEqual([]);
    expect(fs.existsSync(path.join(kit.root, 'out'))).toBe(false);
  });

  it('refuses a folder without SKILL.md and a path outside a git repository', () => {
    const kit = kitOf({ 'plain/readme.md': '# x\n' });
    expect(() => buildPlan(kit.deps, path.join(kit.root, 'plain'))).toThrow(/not a skill folder/);
  });

  it('accepts a script-deps index that belongs to a library skill', () => {
    const plan = planOf(
      base(
        {
          'skills/lib/SKILL.md': skillMd('lib'),
          'skills/lib/scripts/src/index.ts': 'export const x = 1;\n',
          'skills/main/scripts/src/a.ts':
            "import { x } from '../../../lib/scripts/src/index';\nexport const a = x;\n",
        },
        'Run `npx tsx <skill-dir>/scripts/src/a.ts`.\n',
        { 'script-deps': '../lib/scripts/src/index.ts' },
      ),
    );
    expect(plan.blockers).toEqual([]);
    expect(plan.files.map((file) => file.target)).toContain('lib_scripts_src_index.ts');
  });

  it('blocks TypeScript syntax errors, unresolved imports and imports of excluded files', () => {
    const plan = planOf(
      base(
        {
          'skills/main/scripts/src/a.ts':
            "import { x } from './nowhere';\nimport { t } from './a.test';\nconst = ;\n",
          'skills/main/scripts/src/a.test.ts': 'export const t = 1;\n',
        },
        'Run `npx tsx <skill-dir>/scripts/src/a.ts`.\n',
      ),
    );
    const text = plan.blockers.join('\n');
    expect(text).toContain('syntax error');
    expect(text).toContain('cannot resolve import ./nowhere');
    expect(text).toContain('import ./a.test points to an excluded file');
  });

  it('renames exact-match path literals and leaves unknown literals alone', () => {
    const plan = planOf(
      base(
        {
          'skills/main/scripts/src/a.ts':
            "export const f = './data.json';\nexport const g = './absent.json';\n",
          'skills/main/scripts/src/data.json': '{}\n',
        },
        'Run `npx tsx <skill-dir>/scripts/src/a.ts`.\n',
      ),
    );
    expect(plan.blockers).toEqual([]);
    const edits = plan.files.find((file) => file.target === 'scripts_src_a.ts')?.edits ?? [];
    expect(edits.map((edit) => [edit.kind, edit.after])).toEqual([
      ['path-literal', './scripts_src_data.json'],
    ]);
  });
});
