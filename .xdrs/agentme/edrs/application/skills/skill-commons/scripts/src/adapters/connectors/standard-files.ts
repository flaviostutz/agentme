// Reads and writes the standard files; every read validates and every write validates first.
import { promises as fs } from 'node:fs';
import nodePath from 'node:path';

import { formatIssue, validateStandardFile } from '../../app/standard-validate';
import type { FileKind, StandardFile, ValidationIssue } from '../../shared/standard-types';

// Raised when a file is not valid. `halt` is true for an unsupported schema_version; the CLI of a
// skill exits with code 2 for both.
export type StandardFileError = Error & { halt: boolean; issues: ValidationIssue[] };

export const standardFileError = (issues: ValidationIssue[], halt: boolean): StandardFileError =>
  Object.assign(new Error(issues.map((issue) => formatIssue(issue)).join('\n')), {
    name: 'StandardFileError',
    halt,
    issues,
  });

export const isStandardFileError = (error: unknown): error is StandardFileError =>
  error instanceof Error && error.name === 'StandardFileError';

export const parseStandardFile = (
  text: string,
  file: string,
  expectedKind?: FileKind,
): StandardFile => {
  const parsed = ((): unknown => {
    try {
      return JSON.parse(text);
    } catch (error) {
      throw standardFileError(
        [{ file, message: `is not valid JSON: ${(error as Error).message}` }],
        false,
      );
    }
  })();
  const result = validateStandardFile(parsed, file, expectedKind);
  if (!result.ok) throw standardFileError(result.issues, result.halt);
  return result.file;
};

export const readStandardFile = async (
  path: string,
  expectedKind?: FileKind,
): Promise<StandardFile> => parseStandardFile(await fs.readFile(path, 'utf8'), path, expectedKind);

export const writeStandardFile = async (path: string, file: StandardFile): Promise<void> => {
  const result = validateStandardFile(structuredClone(file), path, file.kind);
  if (!result.ok) throw standardFileError(result.issues, result.halt);
  await fs.mkdir(nodePath.dirname(path), { recursive: true });
  await fs.writeFile(path, `${JSON.stringify(file, null, 2)}\n`, 'utf8');
};
