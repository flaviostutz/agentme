// Safe read/update helper for a resolve-pr-comments tracking file
// (`<run>/review-pr-<N>.md`, under `.tmp/resolve-pr-comments/<run-name>/`), keyed by each section's
// stable `id:` value instead of its title text. See SKILL.md's "Editing the tracking file" note.
// Run: npx -y tsx@4.23.15 <skill-dir>/scripts/src/adapters/cli/update-section.ts <command> ... (--help lists commands)
import * as fs from 'node:fs';

import {
  BLOCK_FIELDS,
  LIST_FIELDS,
  SCALAR_FIELDS,
  blockLines,
  findField,
  findSectionById,
  formatRows,
  isNoSectionError,
  listLines,
  listRows,
  readField,
  replaceField,
  requireKind,
  usage,
} from '../../app/section-file';

export interface Io {
  readonly exists: (file: string) => boolean;
  readonly read: (file: string) => string;
  readonly write: (file: string, text: string) => void;
  readonly stdin: () => string;
  readonly out: (text: string) => void;
  readonly err: (text: string) => void;
}

export const nodeIo: Io = {
  exists: (file) => fs.existsSync(file),
  read: (file) => fs.readFileSync(file, 'utf8'),
  write: (file, text) => {
    fs.writeFileSync(file, text);
  },
  stdin: () => fs.readFileSync(0, 'utf8'),
  out: (text) => {
    process.stdout.write(`${text}\n`);
  },
  err: (text) => {
    process.stderr.write(`${text}\n`);
  },
};

const stripFinalNewline = (text: string): string => text.replace(/\n$/, '');

const writeBack = (
  io: Io,
  file: string,
  lines: readonly string[],
  hadTrailingNewline: boolean,
): void => {
  const text = lines.join('\n');
  io.write(file, hadTrailingNewline && !text.endsWith('\n') ? `${text}\n` : text);
};

class UsageError extends Error {
  public override readonly name = 'UsageError';
}

const init = (io: Io, file: string, rest: readonly string[]): void => {
  const [prNumber, prLink, ...summaryParts] = rest;
  if (prNumber === undefined || prLink === undefined || summaryParts.length === 0) {
    throw new UsageError('missing arguments');
  }
  if (io.exists(file)) {
    throw new Error(`refusing to overwrite existing file: ${file}`);
  }
  const rawSummary = stripFinalNewline(io.stdin());
  io.write(
    file,
    `# PR #${prNumber}\n\n${prLink}\n\n${rawSummary}\n\n**Summary**: ${summaryParts.join(' ')}\n`,
  );
  io.out('OK');
};

const appendSection = (io: Io, file: string): void => {
  if (!io.exists(file)) {
    throw new Error(`file does not exist: ${file}`);
  }
  const stdin = stripFinalNewline(io.stdin());
  if (!stdin.startsWith('### ')) {
    throw new Error('stdin must be a full section starting with "### "');
  }
  const stdinLines = stdin.split('\n');
  const idLine = stdinLines.find((l) => /^id:\s*/.test(l));
  if (idLine === undefined) {
    throw new Error('stdin section is missing an "id:" line');
  }
  const sectionId = idLine.replace(/^id:\s*/, '').trim();
  const original = io.read(file);
  const lines = original.split('\n');
  try {
    findSectionById(lines, sectionId);
  } catch (error) {
    if (!isNoSectionError(error)) {
      throw error;
    }
    const separator = lines.at(-1) === '' ? [] : [''];
    writeBack(io, file, [...lines, ...separator, ...stdinLines], original.endsWith('\n'));
    io.out('OK');
    return;
  }
  throw new Error(`a section with id "${sectionId}" already exists in ${file}`);
};

const list = (io: Io, lines: readonly string[], rest: readonly string[]): void => {
  const rows = listRows(lines);
  io.out(rest.includes('--json') ? JSON.stringify(rows, null, 2) : formatRows(rows));
};

const edit = (
  io: Io,
  file: string,
  original: string,
  cmd: string,
  rest: readonly string[],
): void => {
  const [id, field, ...valueParts] = rest;
  if (id === undefined || field === undefined) {
    throw new UsageError('missing arguments');
  }
  const lines = original.split('\n');
  const section = findSectionById(lines, id);
  const f = findField(lines, section.start, section.end, field);
  const trailing = original.endsWith('\n');
  if (cmd === 'get') {
    io.out(readField(lines, f, valueParts.includes('--joined')));
    return;
  }
  if (cmd === 'set') {
    requireKind(field, 'scalar', SCALAR_FIELDS, 'set-block/set-list');
    const value = valueParts.join(' ');
    writeBack(
      io,
      file,
      replaceField(lines, { ...f, contentEnd: f.lineIdx + 1 }, [
        value === '' ? `${field}:` : `${field}: ${value}`,
      ]),
      trailing,
    );
  } else if (cmd === 'set-block') {
    requireKind(field, 'block', BLOCK_FIELDS, 'set (scalar) or set-list');
    writeBack(
      io,
      file,
      replaceField(lines, f, blockLines(field, stripFinalNewline(io.stdin()))),
      trailing,
    );
  } else {
    requireKind(field, 'list', LIST_FIELDS, 'set (scalar) or set-block');
    writeBack(
      io,
      file,
      replaceField(lines, f, listLines(field, stripFinalNewline(io.stdin()))),
      trailing,
    );
  }
  io.out('OK');
};

const dispatch = (io: Io, cmd: string, file: string, rest: readonly string[]): void => {
  if (cmd === 'init') {
    init(io, file, rest);
  } else if (cmd === 'append-section') {
    appendSection(io, file);
  } else if (cmd === 'list') {
    list(io, io.read(file).split('\n'), rest);
  } else if (['get', 'set', 'set-block', 'set-list'].includes(cmd)) {
    edit(io, file, io.read(file), cmd, rest);
  } else {
    throw new UsageError(`unknown command: ${cmd}`);
  }
};

// Runs one command and returns the process exit code.
export const run = (argv: readonly string[], io: Io): number => {
  const [cmd, file, ...rest] = argv;
  if (cmd === '--help' || cmd === '-h') {
    io.out(usage());
    return 0;
  }
  if (cmd === undefined || file === undefined) {
    io.err(usage());
    return 1;
  }
  try {
    dispatch(io, cmd, file, rest);
    return 0;
  } catch (error) {
    if (error instanceof UsageError) {
      io.err(usage());
    } else {
      io.err(`Error: ${error instanceof Error ? error.message : String(error)}`);
    }
    return 1;
  }
};

if (require.main === module) {
  process.exitCode = run(process.argv.slice(2), nodeIo);
}
