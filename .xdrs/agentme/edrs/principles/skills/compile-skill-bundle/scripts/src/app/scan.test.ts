import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { fsConnector } from '../adapters/connectors/fs';
import { runConnector } from '../adapters/connectors/run';

import { importBases, readPyProject, resolvePyModule, scanPython } from './py-scan';
import { renderReport, writeReport } from './report';
import { resolveTsSpecifier, scanTs, syntaxErrorsOf } from './ts-scan';
import { makeKit } from './testkit_mock';

describe('ts-scan', () => {
  it('finds import, export, require and dynamic import specifiers', () => {
    const text = [
      "import a from './a';",
      "export { b } from '../b';",
      "import type { C } from './c';",
      "const d = require('./d');",
      "const e = await import('./e');",
      "import fs from 'node:fs';",
      "const f = path.join('./x/y.json');",
    ].join('\n');
    const scan = scanTs(text, 'file.ts');
    expect(scan.blockers).toEqual([]);
    expect(scan.refs.map((ref) => [ref.kind, ref.specifier])).toEqual([
      ['import', './a'],
      ['import', '../b'],
      ['import', './c'],
      ['import', './d'],
      ['import', './e'],
      ['import', 'node:fs'],
      ['path-literal', './x/y.json'],
    ]);
    const first = scan.refs[0];
    expect(text.slice(first.start, first.end)).toBe('./a');
  });

  it('reports constructs that cannot be flattened', () => {
    const scan = scanTs(
      'const a = __dirname;\nconst b = import.meta.url;\nconst c = require(name);',
      'f.ts',
    );
    expect(scan.blockers).toHaveLength(3);
    expect(scan.blockers[0]).toContain('__dirname');
    expect(scan.blockers[1]).toContain('import.meta');
    expect(scan.blockers[2]).toContain('computed require/import');
  });

  it('reports syntax errors', () => {
    expect(syntaxErrorsOf('const a = ;', 'f.ts').length).toBeGreaterThan(0);
    expect(syntaxErrorsOf('const a = 1;', 'f.ts')).toEqual([]);
  });

  it('resolves specifiers like tsx does', () => {
    const kit = makeKit({
      'src/a.ts': '',
      'src/b.js': '',
      'src/dir/index.ts': '',
      'src/c.ts': '',
    });
    const from = path.join(kit.root, 'src/main.ts');
    const resolved = (specifier: string): string | undefined =>
      resolveTsSpecifier(fsConnector, from, specifier)?.file.replace(`${kit.root}/`, '');
    expect(resolved('./a')).toBe('src/a.ts');
    expect(resolved('./b')).toBe('src/b.js');
    expect(resolved('./c.js')).toBe('src/c.ts');
    expect(resolved('./dir')).toBe('src/dir/index.ts');
    expect(resolved('./missing')).toBeUndefined();
    expect(resolved('lodash')).toBeUndefined();
    kit.cleanup();
  });
});

describe('py-scan', () => {
  const temp = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'csb-py-'));
  afterAll(() => {
    fs.rmSync(temp, { recursive: true, force: true });
  });
  const write = (name: string, content: string): string => {
    const file = path.join(temp, name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, content);
    return file;
  };

  it('scans imports with offsets and dynamic constructs', () => {
    const text =
      'import os\nimport a.b as x\nfrom . import y\nfrom pkg.mod import (z, w as v)\np = __file__\n';
    const scan = scanPython(runConnector, write('scan.py', text));
    if ('error' in scan) throw new Error(scan.error);
    expect(
      scan.imports.map((node) => [
        node.kind,
        node.module,
        node.level,
        node.names.map((n) => n.name),
      ]),
    ).toEqual([
      ['import', null, 0, ['os']],
      ['import', null, 0, ['a.b']],
      ['from', null, 1, ['y']],
      ['from', 'pkg.mod', 0, ['z', 'w']],
    ]);
    expect(text.slice(scan.imports[1].start, scan.imports[1].end)).toBe('import a.b as x');
    expect(scan.dynamic).toEqual([{ what: '__file__', line: 5 }]);
    expect(scan.trivial).toBe(false);
  });

  it('detects trivial files and reports syntax errors', () => {
    const trivial = scanPython(runConnector, write('__init__.py', '"""doc"""\n'));
    expect('error' in trivial ? false : trivial.trivial).toBe(true);
    const broken = scanPython(runConnector, write('broken.py', 'def (:\n'));
    expect('error' in broken ? broken.error : '').toContain('line 1');
  });

  it('reports a missing interpreter', () => {
    const none = scanPython({ run: () => ({ code: 127, stdout: '', stderr: 'nope' }) }, '/x/y.py');
    expect('error' in none ? none.error : '').toContain('python 3.11+ is required');
  });

  it('reads pyproject metadata', () => {
    const file = write(
      'pyproject.toml',
      '[project]\nname = "demo"\nversion = "1.0"\nrequires-python = ">=3.11"\ndependencies = ["requests>=2"]\n[project.scripts]\ndemo = "demo.cli:main"\n',
    );
    const project = readPyProject(runConnector, file);
    expect(project).toEqual({
      name: 'demo',
      version: '1.0',
      requiresPython: '>=3.11',
      dependencies: ['requests>=2'],
      scripts: { demo: 'demo.cli:main' },
    });
  });

  it('resolves modules, packages and relative bases', () => {
    write('src/pkg/__init__.py', '');
    write('src/pkg/mod.py', '');
    write('src/pkg/sub/__init__.py', '');
    const root = path.join(temp, 'src');
    expect(resolvePyModule(fsConnector, [root], 'pkg.mod')).toEqual({
      file: path.join(root, 'pkg/mod.py'),
      isPackage: false,
    });
    expect(resolvePyModule(fsConnector, [root], 'pkg.sub')).toEqual({
      file: path.join(root, 'pkg/sub/__init__.py'),
      isPackage: true,
    });
    expect(resolvePyModule(fsConnector, [root], 'pkg.nothing')).toBeUndefined();
    expect(importBases(path.join(root, 'pkg/mod.py'), 1, [root])).toEqual([path.join(root, 'pkg')]);
    expect(importBases(path.join(root, 'pkg/mod.py'), 0, [root])).toEqual([root]);
  });
});

describe('report', () => {
  const files = { chat: '/r/chat.md', report: '/r/report.md', json: '/r/report.json' };
  const rows = Array.from({ length: 40 }, (_, index) => [`row ${index}`, `cell | ${index}`]);
  const report = {
    command: 'plan',
    title: 'T <x>',
    status: 'attention' as const,
    summary: ['one line'],
    sections: [
      { heading: 'Rows', columns: ['a', 'b'], rows },
      { heading: 'Empty', lines: [] },
      { heading: 'Lines', lines: ['# not a heading', 'second'] },
    ],
  };

  it('caps chat.md and keeps report.md complete', () => {
    const { chat, full } = renderReport(report, files, '/');
    expect(chat).toContain('more in report.md');
    expect(chat).not.toContain('row 39');
    expect(full).toContain('row 39');
    expect(full).toContain('(uncapped: full detail)');
    expect(full.split('\n')[0]).toBe('# T \\<x> (uncapped: full detail)');
    expect(chat).toContain('| # | a | b |');
    expect(chat).toMatch(/\| 1 \| /);
    expect(full).toMatch(/\| 39 \| /);
    expect(chat.startsWith('# T \\<x>')).toBe(true);
    expect(chat.trim().endsWith('[report.json](r/report.json)')).toBe(true);
    expect(full.trim().endsWith('[report.json](report.json)')).toBe(true);
    expect(full).toContain('[chat.md](chat.md) · [report.md](report.md)');
  });

  it('escapes data so it cannot act as markup', () => {
    const { chat } = renderReport(report, files, '/');
    expect(chat).toContain('cell \\| 0');
    expect(chat).toContain('- \\# not a heading');
  });

  it('keeps chat.md under the word cap even with huge sections', () => {
    const huge = {
      ...report,
      sections: [
        {
          heading: 'Rows',
          columns: ['a', 'b'],
          rows: Array.from({ length: 500 }, () => ['w '.repeat(60), 'x']),
        },
      ],
    };
    const { chat } = renderReport(huge, files, '/');
    expect(chat.split(/\s+/).length).toBeLessThan(1000);
  });

  it('writes the three files and returns the chat text', () => {
    const kit = makeKit({});
    const runDir = path.join(kit.root, 'run');
    const chat = writeReport(kit.deps, runDir, report);
    expect(fs.readFileSync(path.join(runDir, 'chat.md'), 'utf8')).toBe(chat);
    expect(JSON.parse(fs.readFileSync(path.join(runDir, 'report.json'), 'utf8')).command).toBe(
      'plan',
    );
    expect(fs.existsSync(path.join(runDir, 'report.md'))).toBe(true);
    kit.cleanup();
  });
});
