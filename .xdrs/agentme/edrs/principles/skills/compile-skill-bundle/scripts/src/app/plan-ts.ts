import path from 'node:path';

import { resolveTsSpecifier, scanTs } from './ts-scan';
import type { TsRef } from './ts-scan';
import { type Ctx, type Pending, includeFile, rel } from './plan-context';

const SPECIFIER_EXTENSIONS = new Set(['.ts', '.tsx', '.js', '.mjs', '.cjs', '.json']);

const stem = (target: string): string =>
  target.slice(0, target.length - path.extname(target).length);

// Keeps the source specifier style: extensionless stays extensionless, an explicit extension stays.
const specifierFor = (target: string, original: string, directory: boolean): string => {
  const extension = path.extname(original);
  const explicit = !directory && SPECIFIER_EXTENSIONS.has(extension);
  return `./${stem(target)}${explicit ? extension : ''}`;
};

const processRef = (ctx: Ctx, file: Pending, ref: TsRef): void => {
  const where = `${rel(ctx, file.source)}`;
  if (ref.kind === 'path-literal') {
    const target = path.resolve(path.dirname(file.source), ref.specifier);
    if (ctx.deps.fs.kind(target) !== 'file') return;
    const included = includeFile(ctx, target, file.source);
    if (!included) {
      ctx.blockers.push(`${where}: path literal ${ref.specifier} points to an excluded file`);
      return;
    }
    file.edits.push({
      start: ref.start,
      end: ref.end,
      after: `./${included.target}`,
      kind: 'path-literal',
      comment: 'exact-match path literal renamed to the flat file name',
    });
    return;
  }
  if (!ref.specifier.startsWith('.')) return;
  const resolved = resolveTsSpecifier(ctx.deps.fs, file.source, ref.specifier);
  if (!resolved) {
    ctx.blockers.push(`${where}: cannot resolve import ${ref.specifier}`);
    return;
  }
  const included = includeFile(ctx, resolved.file, file.source);
  if (!included) {
    ctx.blockers.push(`${where}: import ${ref.specifier} points to an excluded file`);
    return;
  }
  file.edits.push({
    start: ref.start,
    end: ref.end,
    after: specifierFor(included.target, ref.specifier, resolved.directory),
    kind: 'import-specifier',
    comment: 'import specifier renamed to the flat file name',
  });
};

export const processTypescript = (ctx: Ctx, file: Pending): void => {
  const scan = scanTs(file.text ?? '', file.source);
  for (const message of scan.syntaxErrors)
    ctx.blockers.push(`${rel(ctx, file.source)}: syntax error: ${message}`);
  for (const message of scan.blockers) ctx.blockers.push(`${rel(ctx, file.source)} ${message}`);
  for (const ref of scan.refs) {
    processRef(ctx, file, ref);
  }
};
