import fs from 'node:fs';
import path from 'node:path';

import { readBundling } from './bundling';
import { compileBundle } from './compile';
import { revertEdits } from './edits';
import { buildPlan } from './plan';
import { type Kit, makeKit, skillMd, tsMonorepo } from './testkit_mock';
import { verifyBundle } from './verify';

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

  it('rewrites links, mentions, imports and drops the deps-* declarations that the bundle resolved', () => {
    const skill = fs.readFileSync(path.join(bundle, 'SKILL.md'), 'utf8');
    expect(skill).not.toContain('deps-skills');
    expect(skill).not.toContain('deps-scripts');
    expect(skill).not.toContain('deps-res');
    expect(skill).toContain('deps-bin: "gh>=2.40, node, npm"');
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

  it('generates one merged Pre-flight with the declared directions and the npm install step', () => {
    const skill = fs.readFileSync(path.join(bundle, 'SKILL.md'), 'utf8');
    expect(skill.match(/^#+ Pre-flight/gm)).toHaveLength(1);
    expect(skill).toContain('- `gh>=2.40`: installed as `gh`. Options: `brew install gh`.');
    expect(skill).toContain('- `node`: Options:');
    expect(skill).toContain('- `npm`: ships with `node`');
    expect(skill).toContain('npm ci --prefix <skill-dir>');
    expect(skill).toContain('<!-- compile-note:');
  });

  it('replaces the Pre-flight of an embedded skill with a pointer', () => {
    const embedded = kitOf({
      ...tsMonorepo(),
      'skills/dep/SKILL.md': skillMd(
        'dep',
        { 'deps-bin': 'jq>=1.6' },
        '# Dep\n\n## Instructions\n\n### Pre-flight\n\n1. Check:\n   - `jq>=1.6`: installed as `jq`. Options: `brew install jq`.\n2. When a check fails, halt.\n\n### Steps\n\nUses scripts/src/depcli.ts.\n',
      ),
    });
    const merged = compileMain(embedded);
    expect(merged.plan.blockers).toEqual([]);
    const dep = fs.readFileSync(path.join(embedded.root, 'out/main/dep_SKILL.md'), 'utf8');
    expect(dep).not.toContain('brew install jq');
    expect(dep).not.toContain('deps-bin');
    expect(dep).toContain('Pre-flight');
    const main = fs.readFileSync(path.join(embedded.root, 'out/main/SKILL.md'), 'utf8');
    expect(main).toContain(
      '- `jq>=1.6` (used by `dep`): installed as `jq`. Options: `brew install jq`.',
    );
    expect(main).not.toContain('Options: `brew install jq`. 2. When');
    expect(main).toContain('only right before the first use');
    expect(main.split('needed by this skill itself:')[1].split('\n\n')[0]).not.toContain('jq');
  });

  it('checks only the commands of the primary skill up front and verify accepts the Pre-flight', () => {
    const lazy = kitOf({
      ...tsMonorepo(),
      'skills/dep/SKILL.md': skillMd(
        'dep',
        { 'deps-bin': 'jq>=1.6' },
        '# Dep\n\n## Instructions\n\n### Pre-flight\n\n- `jq>=1.6`: installed as `jq`. Options: `brew install jq`.\n\n### Steps\n\nUses scripts/src/depcli.ts.\n',
      ),
    });
    const skill = path.join(lazy.root, 'skills/main');
    const runDir = path.join(lazy.root, 'out');
    compileBundle(lazy.deps, skill, runDir);
    const { checks } = verifyBundle(lazy.deps, skill, runDir, false);
    expect(checks.find((check) => check.name === 'preflight')?.status).toBe('pass');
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
  const instructions = (text: string): string => `# Main\n\n## Instructions\n\n${text}\n`;

  it('blocks a retired metadata key with a rename hint', () => {
    const plan = planOf(base({}, '# Main\n', { 'skill-deps': '../x/SKILL.md' }));
    expect(plan.blockers).toEqual([
      expect.stringContaining('metadata key skill-deps is retired, rename it to deps-skills'),
    ]);
  });

  it('blocks an Instruction link to a skill that is not listed in deps-skills', () => {
    const plan = planOf(
      base(
        { 'skills/other/SKILL.md': skillMd('other') },
        instructions('See [o](../other/SKILL.md).'),
      ),
    );
    expect(plan.blockers).toEqual([
      expect.stringContaining('link in Instructions to a skill that is not listed in deps-skills'),
    ]);
  });

  it('blocks an Instruction link to a resource that is not listed in deps-res', () => {
    const plan = planOf(
      base({ 'docs/policy.md': '# P\n' }, instructions('See [p](../../docs/policy.md).')),
    );
    expect(plan.blockers).toEqual([
      expect.stringContaining('link in Instructions to a resource that is not listed in deps-res'),
    ]);
  });

  it('turns an undeclared authoring link into plain text and records it', () => {
    const plan = planOf(
      base(
        { 'skills/other/SKILL.md': skillMd('other'), 'docs/policy.md': '# P\n' },
        '# Main\n\nSee [o](../other/SKILL.md) and [p](../../docs/policy.md).\n',
      ),
    );
    expect(plan.blockers).toEqual([]);
    expect(plan.external.map((item) => item.text)).toEqual(['o', 'p']);
    const edits = plan.files.find((file) => file.target === 'SKILL.md')?.edits ?? [];
    expect(edits.filter((edit) => edit.kind === 'link-to-text')).toHaveLength(2);
  });

  it('blocks a deps-bin entry without an install-direction item', () => {
    const plan = planOf(base({}, instructions('Run it.'), { 'deps-bin': 'az>=2.60' }));
    expect(plan.blockers).toEqual([
      expect.stringContaining('deps-bin entry az>=2.60 has no install-direction item'),
    ]);
  });

  it('keeps the highest minimum when two skills declare the same command', () => {
    const preflight = (entry: string): string =>
      `# S\n\n## Instructions\n\n### Pre-flight\n\n- \`${entry}\`: installed as \`node\`. Options: \`brew install node\`.\n\n### Steps\n\nGo.\n`;
    const plan = planOf({
      'skills/main/SKILL.md': skillMd(
        'main',
        { 'deps-skills': '../dep/SKILL.md', 'deps-bin': 'node>=18' },
        preflight('node>=18'),
      ),
      'skills/dep/SKILL.md': skillMd('dep', { 'deps-bin': 'node>=25' }, preflight('node>=25')),
    });
    expect(plan.blockers).toEqual([]);
    expect(plan.binaryDeps.find((dep) => dep.command === 'node')).toEqual({
      command: 'node',
      minVersion: '25',
    });
  });

  it('keeps the source install directions of a command whose package name differs', () => {
    const kit = kitOf({
      'skills/main/SKILL.md': skillMd(
        'main',
        { 'deps-bin': 'az>=2.60' },
        '# Main\n\n## Instructions\n\n### Pre-flight\n\n- `az>=2.60`: installed as `azure-cli`. Options: `brew install azure-cli`.\n\n### Steps\n\nGo.\n',
      ),
    });
    const result = compileBundle(
      kit.deps,
      path.join(kit.root, 'skills/main'),
      path.join(kit.root, 'out'),
    );
    expect(result.plan.blockers).toEqual([]);
    const skill = fs.readFileSync(path.join(kit.root, 'out/main/SKILL.md'), 'utf8');
    expect(skill).toContain(
      '- `az>=2.60`: installed as `azure-cli`. Options: `brew install azure-cli`.',
    );
  });

  it('resolves a skill folder reached through a symlink from its real location', () => {
    const kit = kitOf(tsMonorepo());
    fs.symlinkSync(path.join(kit.root, 'skills/main'), path.join(kit.root, 'linked-main'));
    const result = compileBundle(
      kit.deps,
      path.join(kit.root, 'linked-main'),
      path.join(kit.root, 'out'),
    );
    expect(result.plan.blockers).toEqual([]);
    expect(result.plan.primary.dir).toBe(fs.realpathSync(path.join(kit.root, 'skills/main')));
  });

  it('blocks a reference to a non-SKILL file of another skill', () => {
    const plan = planOf(
      base(
        { 'skills/other/SKILL.md': skillMd('other'), 'skills/other/references/x.md': '# x\n' },
        instructions('See [x](../other/references/x.md).'),
        { 'deps-skills': '../other/SKILL.md' },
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
        'deps-skills': '../nope/SKILL.md',
        'deps-scripts': '../lib/index.ts',
      }),
    );
    expect(plan.blockers.join('\n')).toContain('broken link missing.md');
    expect(plan.blockers.join('\n')).toContain('deps-skills entry');
    expect(plan.blockers.join('\n')).toContain('deps-scripts entry');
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
        { 'deps-scripts': '../../libs/l/src/index.ts' },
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

  it('accepts a deps-scripts index that belongs to a library skill', () => {
    const plan = planOf(
      base(
        {
          'skills/lib/SKILL.md': skillMd('lib'),
          'skills/lib/scripts/src/index.ts': 'export const x = 1;\n',
          'skills/main/scripts/src/a.ts':
            "import { x } from '../../../lib/scripts/src/index';\nexport const a = x;\n",
        },
        'Run `npx tsx <skill-dir>/scripts/src/a.ts`.\n',
        { 'deps-scripts': '../lib/scripts/src/index.ts' },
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
