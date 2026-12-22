import fs from 'node:fs';
import path from 'node:path';

import { compileBundle } from './compile';
import { buildPlan } from './plan';
import { type Kit, makeKit, skillMd } from './testkit_mock';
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

const pyproject = (scripts = 'demo-cmd = "demo_pkg.adapters.cli:main"'): string =>
  `[project]\nname = "demo"\nversion = "0.1.0"\nrequires-python = ">=3.11"\ndependencies = ["requests>=2"]\n[project.scripts]\n${scripts}\n`;

const pyFiles = (cli: string, extra: Record<string, string> = {}): Record<string, string> => ({
  '.mise.toml': '[tools]\nuv = "0.12.23"\n',
  'skills/py/SKILL.md': skillMd(
    'py',
    {},
    '# Py\n\nRun `uvx --from <skill-dir>/scripts demo-cmd --help`.\n\nSee scripts/src/demo_pkg/app/logic.py.\n',
  ),
  'skills/py/scripts/pyproject.toml': pyproject(),
  'skills/py/scripts/src/demo_pkg/__init__.py': '',
  'skills/py/scripts/src/demo_pkg/adapters/__init__.py': '',
  'skills/py/scripts/src/demo_pkg/adapters/cli.py': cli,
  'skills/py/scripts/src/demo_pkg/app/__init__.py': '',
  'skills/py/scripts/src/demo_pkg/app/logic.py': 'def run():\n    return 1\n',
  ...extra,
});

const GOOD_CLI = 'from demo_pkg.app import logic\n\ndef main():\n    logic.run()\n';

describe('compile a Python skill', () => {
  it('flattens modules, rewrites imports and the entry point and merges pyproject', () => {
    const kit = kitOf(pyFiles(GOOD_CLI));
    const runDir = path.join(kit.root, 'out');
    const result = compileBundle(kit.deps, path.join(kit.root, 'skills/py'), runDir);
    expect(result.plan.blockers).toEqual([]);
    const bundle = path.join(runDir, 'py');
    expect(fs.readdirSync(bundle).sort()).toEqual([
      'SKILL.md',
      'bundling.json',
      'pyproject.toml',
      'scripts_src_demo_pkg_adapters_cli.py',
      'scripts_src_demo_pkg_app_logic.py',
    ]);
    const toml = fs.readFileSync(path.join(bundle, 'pyproject.toml'), 'utf8');
    expect(toml).toContain('demo-cmd = "scripts_src_demo_pkg_adapters_cli:main"');
    expect(toml).toContain('requests>=2');
    expect(
      fs.readFileSync(path.join(bundle, 'scripts_src_demo_pkg_adapters_cli.py'), 'utf8'),
    ).toContain('import scripts_src_demo_pkg_app_logic as logic');
    const skill = fs.readFileSync(path.join(bundle, 'SKILL.md'), 'utf8');
    expect(skill).toContain('uvx --from <skill-dir> demo-cmd --help');
    expect(skill).toContain('- `uv>=0.3`:');
    expect(skill).toContain('installs on demand');
  });

  it('rewrites the scripts folder wording and a placeholder command path', () => {
    const kit = kitOf(
      pyFiles(GOOD_CLI, {
        'skills/py/SKILL.md': skillMd(
          'py',
          {},
          "# Py\n\nThe commands of the skill's `scripts` folder run with `uvx --from <skill-dir>/scripts demo-cmd`; entry points are `<skill-dir>/scripts/src/demo_pkg/adapters/<name>.py`.\n",
        ),
      }),
    );
    const runDir = path.join(kit.root, 'out');
    compileBundle(kit.deps, path.join(kit.root, 'skills/py'), runDir);
    const skill = fs.readFileSync(path.join(runDir, 'py', 'SKILL.md'), 'utf8');
    expect(skill).toContain('The commands of this bundle folder run');
    expect(skill).toContain('`<skill-dir>/scripts_src_demo_pkg_adapters_<name>.py`');
    expect(skill).not.toContain("skill's `scripts` folder");
  });

  it('passes the static verification and runs the entry point through uvx', () => {
    const kit = kitOf(pyFiles(GOOD_CLI));
    const runDir = path.join(kit.root, 'out');
    const skill = path.join(kit.root, 'skills/py');
    compileBundle(kit.deps, skill, runDir);
    const { checks } = verifyBundle(kit.deps, skill, runDir, false);
    expect(checks.filter((check) => check.status === 'fail')).toEqual([]);
    expect(kit.calls.some((call) => call.command.endsWith('uvx'))).toBe(true);
  });

  it('blocks dotted imports without an alias and __file__', () => {
    const kit = kitOf(
      pyFiles(
        'import demo_pkg.app.logic\nfrom pathlib import Path\nHERE = Path(__file__).parent\n',
      ),
    );
    const blockers = buildPlan(kit.deps, path.join(kit.root, 'skills/py')).blockers.join('\n');
    expect(blockers).toMatch(/__file__/);
    expect(blockers).toMatch(/without "as"/);
  });

  it('bundles the __init__ of a package with code as a module named after the package', () => {
    const kit = kitOf(
      pyFiles('from demo_pkg.app import logic, VALUE\nfrom demo_pkg import app as pkg\n', {
        'skills/py/scripts/src/demo_pkg/app/__init__.py': 'VALUE = 1\n',
      }),
    );
    const runDir = path.join(kit.root, 'out');
    const { plan } = compileBundle(kit.deps, path.join(kit.root, 'skills/py'), runDir);
    expect(plan.blockers).toEqual([]);
    const bundle = path.join(runDir, 'py');
    expect(fs.readdirSync(bundle)).toContain('scripts_src_demo_pkg_app.py');
    const cli = fs.readFileSync(path.join(bundle, 'scripts_src_demo_pkg_adapters_cli.py'), 'utf8');
    expect(cli).toContain('from scripts_src_demo_pkg_app import VALUE');
    expect(cli).toContain('import scripts_src_demo_pkg_app_logic as logic');
    expect(cli).toContain('import scripts_src_demo_pkg_app as pkg');
    expect(fs.readFileSync(path.join(bundle, 'pyproject.toml'), 'utf8')).toContain(
      'scripts_src_demo_pkg_app',
    );
  });

  it('does not bundle a package __init__ that only a dotted import passes through', () => {
    const kit = kitOf(
      pyFiles('import demo_pkg.app.logic as logic\n', {
        'skills/py/scripts/src/demo_pkg/__init__.py': 'X = 1\n',
      }),
    );
    const runDir = path.join(kit.root, 'out');
    const { plan } = compileBundle(kit.deps, path.join(kit.root, 'skills/py'), runDir);
    expect(plan.blockers).toEqual([]);
    expect(fs.readdirSync(path.join(runDir, 'py'))).not.toContain('scripts_src_demo_pkg.py');
  });

  it('rewrites relative and from-module imports and blocks unresolvable ones', () => {
    const kit = kitOf(
      pyFiles(
        'from .. import app\nfrom ..app.logic import run\nfrom . import missing\nfrom ..nothing import z\n',
      ),
    );
    const plan = buildPlan(kit.deps, path.join(kit.root, 'skills/py'));
    const text = plan.blockers.join('\n');
    expect(text).toContain('cannot resolve relative import ..nothing');
    expect(text).toContain('missing');
    const edits =
      plan.files.find((file) => file.target === 'scripts_src_demo_pkg_adapters_cli.py')?.edits ??
      [];
    expect(edits.map((edit) => edit.after)).toEqual(
      expect.arrayContaining(['from scripts_src_demo_pkg_app_logic import run']),
    );
  });

  it('blocks python imports of excluded files', () => {
    const kit = kitOf(
      pyFiles('from demo_pkg.app import logic_test\n', {
        'skills/py/scripts/src/demo_pkg/app/logic_test.py': 'X = 1\n',
      }),
    );
    expect(buildPlan(kit.deps, path.join(kit.root, 'skills/py')).blockers.join('\n')).toMatch(
      /excluded file|import/,
    );
  });
});
