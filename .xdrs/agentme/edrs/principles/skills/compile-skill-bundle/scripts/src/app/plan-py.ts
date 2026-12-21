import path from 'node:path';

import { type Edit } from './edits';
import { type Ctx, type Pending, includeFile, isInside, rel } from './plan-context';
import { importBases, resolvePyModule, scanPython } from './py-scan';
import type { PyAlias, PyImport, PyModule } from './py-scan';

// Nearest folder with a pyproject.toml, then its `src` layout: the roots absolute imports resolve against.
export const pythonRoots = (ctx: Ctx, file: string): readonly string[] => {
  const walk = (dir: string): string | undefined => {
    if (!isInside(ctx.repoRoot, dir)) return undefined;
    return ctx.deps.fs.kind(path.join(dir, 'pyproject.toml')) === 'file'
      ? dir
      : walk(path.dirname(dir));
  };
  const project = walk(path.dirname(file));
  if (!project) return [path.dirname(file)];
  return [path.join(project, 'src'), project].filter((dir) => ctx.deps.fs.kind(dir) === 'dir');
};

const moduleName = (target: string): string => target.slice(0, target.length - '.py'.length);

type Piece = { line: string };

// Resolves a module file for bundling; a package marker is usable only when it is empty or a docstring.
const useModule = (ctx: Ctx, file: Pending, found: PyModule, where: string): string | undefined => {
  if (found.isPackage) {
    const scan = scanPython(ctx.deps.run, found.file);
    if (!('error' in scan) && scan.trivial) return undefined;
    ctx.blockers.push(
      `${where}: ${rel(ctx, found.file)} is a package with code; flat bundles cannot run package __init__ modules`,
    );
    return undefined;
  }
  const included = includeFile(ctx, found.file, file.source);
  if (!included) {
    ctx.blockers.push(`${where}: import points to an excluded file ${rel(ctx, found.file)}`);
    return undefined;
  }
  return moduleName(included.target);
};

const aliasText = (alias: PyAlias): string =>
  alias.asname ? `${alias.name} as ${alias.asname}` : alias.name;

// Importing a.b.c runs the __init__ of a and a.b; the flat bundle drops package files, so they must be empty.
const guardPackages = (
  ctx: Ctx,
  file: Pending,
  bases: readonly string[],
  dotted: string,
  where: string,
): void => {
  const parts = dotted.split('.').filter(Boolean);
  for (let end = 1; end <= parts.length; end += 1) {
    const pkg = resolvePyModule(ctx.deps.fs, bases, parts.slice(0, end).join('.'));
    if (pkg?.isPackage) useModule(ctx, file, pkg, where);
  }
};

const rewriteImport = (
  ctx: Ctx,
  file: Pending,
  node: PyImport,
  roots: readonly string[],
  where: string,
): Piece[] | undefined => {
  const results = node.names.map((alias): Piece & { changed: boolean } => {
    const found = resolvePyModule(ctx.deps.fs, roots, alias.name);
    if (!found) return { line: `import ${aliasText(alias)}`, changed: false };
    guardPackages(ctx, file, roots, alias.name, where);
    const flat = useModule(ctx, file, found, where);
    if (flat === undefined) return { line: `import ${aliasText(alias)}`, changed: false };
    if (!alias.asname && alias.name.includes('.')) {
      ctx.blockers.push(
        `${where}: "import ${alias.name}" without "as" cannot be flattened; add an alias`,
      );
    }
    return { line: `import ${flat} as ${alias.asname ?? alias.name}`, changed: true };
  });
  return results.some((piece) => piece.changed) ? results : undefined;
};

const emptyPackageBlocker = (ctx: Ctx, found: PyModule, name: string, where: string): string => {
  const scan = scanPython(ctx.deps.run, found.file);
  const trivial = !('error' in scan) && scan.trivial;
  return trivial
    ? `${where}: ${name} is not a module of the empty package ${rel(ctx, found.file)}`
    : `${where}: ${rel(ctx, found.file)} is a package with code; flat bundles cannot run package __init__ modules`;
};

const rewriteFrom = (
  ctx: Ctx,
  file: Pending,
  node: PyImport,
  roots: readonly string[],
  where: string,
): Piece[] | undefined => {
  const bases = importBases(file.source, node.level, roots);
  const dotted = node.module ?? '';
  const found = resolvePyModule(ctx.deps.fs, bases, dotted);
  if (!found) {
    if (node.level > 0)
      ctx.blockers.push(
        `${where}: cannot resolve relative import ${'.'.repeat(node.level)}${dotted}`,
      );
    return undefined;
  }
  const moduleFlat = found.isPackage ? undefined : useModule(ctx, file, found, where);
  guardPackages(ctx, file, bases, dotted, where);
  const symbols: string[] = [];
  const modules: string[] = [];
  for (const alias of node.names) {
    const sub =
      alias.name === '*'
        ? undefined
        : resolvePyModule(ctx.deps.fs, bases, [dotted, alias.name].filter(Boolean).join('.'));
    const subFlat = sub ? useModule(ctx, file, sub, where) : undefined;
    if (subFlat !== undefined) {
      modules.push(`import ${subFlat} as ${alias.asname ?? alias.name}`);
    } else if (moduleFlat !== undefined) {
      symbols.push(aliasText(alias));
    } else if (found.isPackage && !sub) {
      ctx.blockers.push(emptyPackageBlocker(ctx, found, alias.name, where));
    }
  }
  const head =
    symbols.length > 0 && moduleFlat !== undefined
      ? [{ line: `from ${moduleFlat} import ${symbols.join(', ')}` }]
      : [];
  return [...head, ...modules.map((line) => ({ line }))];
};

const joinStatement = (text: string, start: number, pieces: readonly Piece[]): string => {
  const lineStart = text.lastIndexOf('\n', start - 1) + 1;
  const before = text.slice(lineStart, start);
  const separator = before.trim() === '' ? `\n${before}` : '; ';
  return pieces.map((piece) => piece.line).join(separator);
};

export const processPython = (ctx: Ctx, file: Pending): void => {
  const where = rel(ctx, file.source);
  const scan = scanPython(ctx.deps.run, file.source);
  if ('error' in scan) {
    ctx.blockers.push(`${where}: ${scan.error}`);
    return;
  }
  for (const item of scan.dynamic) {
    ctx.blockers.push(
      `${where} line ${item.line}: ${item.what} builds module or file paths at runtime and cannot be flattened`,
    );
  }
  const roots = pythonRoots(ctx, file.source);
  const text = file.text ?? '';
  for (const node of scan.imports) {
    const label = `${where} line ${node.line}`;
    const pieces =
      node.kind === 'import'
        ? rewriteImport(ctx, file, node, roots, label)
        : rewriteFrom(ctx, file, node, roots, label);
    if (!pieces) continue;
    const edit: Edit = {
      start: node.start,
      end: node.end,
      after: joinStatement(text, node.start, pieces),
      kind: 'python-import',
      comment: 'import of a project module renamed to the flat module name',
    };
    file.edits.push(edit);
  }
};
