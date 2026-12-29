import path from 'node:path';

import * as ts from 'typescript';

import type { FsPort } from './ports';

export type TsRef = {
  kind: 'import' | 'path-literal';
  specifier: string;
  // Range of the specifier text, inside the quotes.
  start: number;
  end: number;
};

export type TsScan = {
  refs: readonly TsRef[];
  blockers: readonly string[];
  syntaxErrors: readonly string[];
};

const literalText = (node: ts.Node): string | undefined =>
  ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node) ? node.text : undefined;

const lineOf = (source: ts.SourceFile, node: ts.Node): number =>
  source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1;

const refOf = (source: ts.SourceFile, node: ts.Node, kind: TsRef['kind']): TsRef | undefined => {
  const specifier = literalText(node);
  return specifier === undefined
    ? undefined
    : { kind, specifier, start: node.getStart(source) + 1, end: node.getEnd() - 1 };
};

const isRequireCall = (node: ts.CallExpression): boolean =>
  (ts.isIdentifier(node.expression) && node.expression.text === 'require') ||
  (ts.isPropertyAccessExpression(node.expression) &&
    ts.isIdentifier(node.expression.expression) &&
    node.expression.expression.text === 'require');

type Found = { refs: TsRef[]; blockers: string[] };

const importSpecifierNode = (node: ts.Node): ts.Node | undefined => {
  if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier)
    return node.moduleSpecifier;
  if (ts.isImportEqualsDeclaration(node) && ts.isExternalModuleReference(node.moduleReference))
    return node.moduleReference.expression;
  if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument))
    return node.argument.literal;
  return undefined;
};

const visitCall = (
  source: ts.SourceFile,
  node: ts.CallExpression,
  found: Found,
  handled: Set<ts.Node>,
): void => {
  const [argument] = node.arguments;
  const ref = argument ? refOf(source, argument, 'import') : undefined;
  if (ref && argument) {
    found.refs.push(ref);
    handled.add(argument);
  } else {
    found.blockers.push(
      `line ${lineOf(source, node)}: computed require/import cannot be flattened`,
    );
  }
};

const visitLiteral = (source: ts.SourceFile, node: ts.Node, found: Found): void => {
  const text = literalText(node);
  if (text === undefined || !/^\.{1,2}\//.test(text)) return;
  const ref = refOf(source, node, 'path-literal');
  if (ref) found.refs.push(ref);
};

const visit = (source: ts.SourceFile, node: ts.Node, found: Found, handled: Set<ts.Node>): void => {
  const specifierNode = importSpecifierNode(node);
  if (specifierNode) {
    const ref = refOf(source, specifierNode, 'import');
    if (ref) found.refs.push(ref);
    handled.add(specifierNode);
  } else if (
    ts.isCallExpression(node) &&
    (isRequireCall(node) || node.expression.kind === ts.SyntaxKind.ImportKeyword)
  ) {
    visitCall(source, node, found, handled);
  } else if (ts.isIdentifier(node) && (node.text === '__dirname' || node.text === '__filename')) {
    found.blockers.push(
      `line ${lineOf(source, node)}: ${node.text} builds paths at runtime and cannot be flattened`,
    );
  } else if (ts.isMetaProperty(node) && node.keywordToken === ts.SyntaxKind.ImportKeyword) {
    found.blockers.push(
      `line ${lineOf(source, node)}: import.meta builds paths at runtime and cannot be flattened`,
    );
  } else if (!handled.has(node)) {
    visitLiteral(source, node, found);
  }
  ts.forEachChild(node, (child) => {
    visit(source, child, found, handled);
  });
};

export const syntaxErrorsOf = (text: string, fileName: string): readonly string[] =>
  (
    ts.transpileModule(text, {
      fileName,
      reportDiagnostics: true,
      compilerOptions: { target: ts.ScriptTarget.ES2022 },
    }).diagnostics ?? []
  ).map((diagnostic) => ts.flattenDiagnosticMessageText(diagnostic.messageText, '\n'));

export const scanTs = (text: string, fileName: string): TsScan => {
  const source = ts.createSourceFile(fileName, text, ts.ScriptTarget.Latest, true);
  const found: Found = { refs: [], blockers: [] };
  visit(source, source, found, new Set());
  return {
    refs: found.refs,
    blockers: found.blockers,
    syntaxErrors: syntaxErrorsOf(text, fileName),
  };
};

export type TsResolution = { file: string; directory: boolean };

const SOURCE_EXTENSIONS = ['.ts', '.tsx', '.js', '.mjs', '.cjs', '.json'];

// Resolves a relative specifier the way tsx does: exact file, `.js` mapped to `.ts`, extension probing, directory index.
export const resolveTsSpecifier = (
  fs: FsPort,
  fromFile: string,
  specifier: string,
): TsResolution | undefined => {
  if (!specifier.startsWith('.')) return undefined;
  const base = path.resolve(path.dirname(fromFile), specifier);
  const mapped = /\.(c|m)?js$/.test(base)
    ? [base.replace(/\.(c|m)?js$/, (_m, flavour: string | undefined) => `.${flavour ?? ''}ts`)]
    : [];
  const candidates: readonly TsResolution[] = [
    ...[base, ...mapped].map((file) => ({ file, directory: false })),
    ...SOURCE_EXTENSIONS.map((extension) => ({ file: `${base}${extension}`, directory: false })),
    ...SOURCE_EXTENSIONS.map((extension) => ({
      file: path.join(base, `index${extension}`),
      directory: true,
    })),
  ];
  return candidates.find((candidate) => fs.kind(candidate.file) === 'file');
};
