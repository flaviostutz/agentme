import path from 'node:path';

import type { FsPort, RunPort } from './ports';

// Embedded so the skill ships no extra file; python's own parser is the only reliable Python scanner.
const HELPER = String.raw`
import ast, json, sys

def imports(path):
    with open(path, encoding='utf-8', newline='') as handle:
        text = handle.read()
    try:
        tree = ast.parse(text)
    except SyntaxError as error:
        return {'error': '%s (line %s)' % (error.msg, error.lineno)}
    lines = text.split('\n')
    starts = [0]
    for line in lines:
        starts.append(starts[-1] + len(line) + 1)
    def offset(lineno, col):
        return starts[lineno - 1] + len(lines[lineno - 1].encode('utf-8')[:col].decode('utf-8', 'ignore'))
    found, dynamic = [], []
    for node in ast.walk(tree):
        if isinstance(node, ast.Import):
            kind, module, level = 'import', None, 0
        elif isinstance(node, ast.ImportFrom):
            kind, module, level = 'from', node.module, node.level
        else:
            if isinstance(node, ast.Name) and node.id in ('__file__', '__import__'):
                dynamic.append({'what': node.id, 'line': node.lineno})
            elif isinstance(node, ast.Attribute) and node.attr == 'import_module':
                dynamic.append({'what': 'import_module', 'line': node.lineno})
            continue
        found.append({
            'kind': kind, 'module': module, 'level': level, 'line': node.lineno,
            'start': offset(node.lineno, node.col_offset), 'end': offset(node.end_lineno, node.end_col_offset),
            'names': [{'name': alias.name, 'asname': alias.asname} for alias in node.names],
        })
    trivial = all(
        isinstance(node, ast.Pass) or (isinstance(node, ast.Expr) and isinstance(node.value, ast.Constant) and isinstance(node.value.value, str))
        for node in tree.body)
    return {'imports': found, 'dynamic': dynamic, 'trivial': trivial}

def project(path):
    import tomllib
    with open(path, 'rb') as handle:
        data = tomllib.load(handle)
    meta = data.get('project', {})
    return {'name': meta.get('name'), 'version': meta.get('version'), 'requiresPython': meta.get('requires-python'),
            'dependencies': meta.get('dependencies', []), 'scripts': meta.get('scripts', {})}

print(json.dumps({'imports': imports, 'project': project}[sys.argv[1]](sys.argv[2])))
`;

export type PyAlias = { name: string; asname: string | null };

export type PyImport = {
  kind: 'import' | 'from';
  module: string | null;
  level: number;
  line: number;
  start: number;
  end: number;
  names: readonly PyAlias[];
};

export type PyScan = {
  imports: readonly PyImport[];
  dynamic: readonly { what: string; line: number }[];
  trivial: boolean;
};

export type PyProject = {
  name: string | null;
  version: string | null;
  requiresPython: string | null;
  dependencies: readonly string[];
  scripts: Readonly<Record<string, string>>;
};

const callHelper = <T>(run: RunPort, mode: string, file: string): T | { error: string } => {
  const attempts: readonly (readonly [string, readonly string[]])[] = [
    ['python3', ['-c', HELPER, mode, file]],
    ['uv', ['run', '--no-project', 'python', '-c', HELPER, mode, file]],
  ];
  const result = attempts
    .map(([command, args]) => run.run(command, args, path.dirname(file)))
    .find((attempt) => attempt.code === 0);
  if (!result)
    return {
      error: 'python 3.11+ is required to scan Python sources (python3 or uv not found or too old)',
    };
  return JSON.parse(result.stdout) as T | { error: string };
};

export const scanPython = (run: RunPort, file: string): PyScan | { error: string } =>
  callHelper<PyScan>(run, 'imports', file);

export const readPyProject = (run: RunPort, file: string): PyProject | { error: string } =>
  callHelper<PyProject>(run, 'project', file);

export type PyModule = { file: string; isPackage: boolean };

const moduleAt = (fs: FsPort, base: string, packageOnly = false): PyModule | undefined => {
  if (!packageOnly && fs.kind(`${base}.py`) === 'file')
    return { file: `${base}.py`, isPackage: false };
  const init = path.join(base, '__init__.py');
  return fs.kind(init) === 'file' ? { file: init, isPackage: true } : undefined;
};

// Base directories for an import: the file's package for relative imports, otherwise the source roots.
export const importBases = (
  fromFile: string,
  level: number,
  roots: readonly string[],
): readonly string[] =>
  level > 0
    ? [
        Array.from({ length: level - 1 }).reduce<string>(
          (dir) => path.dirname(dir),
          path.dirname(fromFile),
        ),
      ]
    : roots;

export const resolvePyModule = (
  fs: FsPort,
  bases: readonly string[],
  dotted: string,
): PyModule | undefined => {
  const parts = dotted === '' ? [] : dotted.split('.');
  return bases
    .map((base) => moduleAt(fs, path.join(base, ...parts), parts.length === 0))
    .find((found) => found !== undefined);
};
