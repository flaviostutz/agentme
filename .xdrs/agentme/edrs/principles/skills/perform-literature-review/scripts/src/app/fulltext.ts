import path from 'node:path';

import { usageError } from '../shared/errors';

import { parseArgs, type ParsedArgs, printHelpIfRequested, requireString } from './args';
import { loadCandidates, requireRun } from './model';
import type { Deps } from './ports';

const USAGE =
  'fulltext-convert (--url <https-url> | --file <path> | --run <node-dir> --id <S-id>) --out <file.md>';

export const MAX_BYTES = 50 * 1024 * 1024;
export const MARKITDOWN_SPEC = 'markitdown[pdf]==0.1.5';
export const MIN_WORDS = 50;
const CONVERT_TIMEOUT_MS = 10 * 60 * 1000;

const EXTENSIONS: Record<string, string> = {
  'application/pdf': '.pdf',
  'text/html': '.html',
  'application/xhtml+xml': '.html',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': '.docx',
  'text/plain': '.txt',
};
const FILE_EXTENSIONS = new Set(['.pdf', '.docx', '.html', '.htm', '.txt', '.md']);

export type FulltextStatus =
  | 'ok'
  | 'download-failed'
  | 'too-large'
  | 'unsupported'
  | 'preflight-missing-uvx'
  | 'convert-failed'
  | 'empty-text'
  | 'no-oa-url';

type Outcome = { status: FulltextStatus; message?: string; words?: number };

const isPdf = (bytes: Uint8Array): boolean =>
  new TextDecoder().decode(bytes.slice(0, 5)) === '%PDF-';

export const extensionFor = (
  contentType: string | undefined,
  bytes: Uint8Array,
): string | undefined => {
  const mime = (contentType ?? '').split(';')[0]?.trim().toLowerCase() ?? '';
  return EXTENSIONS[mime] ?? (isPdf(bytes) ? '.pdf' : undefined);
};

// Finds a way to run uvx: MARKITDOWN_BIN override, then mise, then a uvx on PATH.
export const converterPrefix = (deps: Deps): string[] | undefined => {
  const override = deps.env['MARKITDOWN_BIN'];
  if (override !== undefined && override.trim() !== '') return override.split(' ').filter(Boolean);
  if (deps.proc.run('mise', ['exec', '--', 'uvx', '--version'], 120_000).code === 0) {
    return ['mise', 'exec', '--', 'uvx', '--from', MARKITDOWN_SPEC, 'markitdown'];
  }
  if (deps.proc.run('uvx', ['--version'], 60_000).code === 0)
    return ['uvx', '--from', MARKITDOWN_SPEC, 'markitdown'];
  return undefined;
};

export const wordCount = (text: string): number => text.split(/\s+/u).filter(Boolean).length;

const convert = (deps: Deps, input: string, out: string): Outcome => {
  const prefix = converterPrefix(deps);
  if (prefix === undefined) {
    return {
      status: 'preflight-missing-uvx',
      message:
        'uvx was not found; ask the human to install uv (https://docs.astral.sh/uv/) or continue abstract-only',
    };
  }
  const [bin, ...args] = prefix;
  const result = deps.proc.run(bin ?? 'uvx', [...args, input], CONVERT_TIMEOUT_MS);
  if (result.code !== 0)
    return { status: 'convert-failed', message: result.stderr.trim().slice(-500) };
  const words = wordCount(result.stdout);
  if (words < MIN_WORDS)
    return { status: 'empty-text', message: 'no text layer (scanned document?)', words };
  deps.files.mkdirp(path.dirname(out));
  deps.files.write(out, result.stdout);
  return { status: 'ok', words };
};

const fromUrl = async (deps: Deps, url: string, out: string): Promise<Outcome> => {
  if (!url.startsWith('https://')) throw usageError('--url must be an https URL');
  const download = await deps.http.download(url, MAX_BYTES);
  if (download.tooLarge)
    return { status: 'too-large', message: `larger than ${MAX_BYTES / 1024 / 1024} MB` };
  if (download.status !== 200 || download.bytes === undefined) {
    return { status: 'download-failed', message: `HTTP ${download.status}` };
  }
  const extension = extensionFor(download.contentType, download.bytes);
  if (extension === undefined)
    return { status: 'unsupported', message: `content type ${download.contentType ?? 'unknown'}` };
  const temp = `${out}.download${extension}`;
  deps.files.mkdirp(path.dirname(out));
  deps.files.write(temp, download.bytes);
  try {
    return convert(deps, temp, out);
  } finally {
    deps.files.remove(temp);
  }
};

const fromFile = (deps: Deps, file: string, out: string): Outcome => {
  if (!deps.files.exists(file)) throw usageError(`file not found: ${file}`);
  const extension = path.extname(file).toLowerCase();
  if (!FILE_EXTENSIONS.has(extension)) {
    return {
      status: 'unsupported',
      message: `extension ${extension || '(none)'}; use pdf, docx, html, txt or md`,
    };
  }
  return convert(deps, file, out);
};

type Target = { url?: string; file?: string; id?: string };

const target = (parsed: ParsedArgs): Target => {
  const url = typeof parsed['url'] === 'string' ? parsed['url'] : undefined;
  const file = typeof parsed['file'] === 'string' ? parsed['file'] : undefined;
  const id = typeof parsed['id'] === 'string' ? parsed['id'] : undefined;
  const given = [url, file, id].filter((value) => value !== undefined).length;
  if (given !== 1)
    throw usageError(`give exactly one of --url, --file or --run with --id. Usage: ${USAGE}`);
  if (id !== undefined) return { id };
  return url === undefined ? { file } : { url };
};

type Attempt = { url: string; status: FulltextStatus; message?: string };

// Tries every open-access copy of a candidate in order until one converts.
const fromCandidate = async (
  deps: Deps,
  run: string,
  id: string,
  out: string,
): Promise<Outcome & { attempts: Attempt[] }> => {
  const found = loadCandidates(deps.files, run).find((candidate) => candidate.id === id);
  if (found === undefined) throw usageError(`candidate ${id} not found in ${run}`);
  const urls = found.oaUrls ?? (found.oaPdfUrl === null ? [] : [found.oaPdfUrl]);
  const attempts: Attempt[] = [];
  for (const url of urls) {
    const outcome = await fromUrl(deps, url, out);
    attempts.push({ url, status: outcome.status, message: outcome.message });
    if (outcome.status === 'ok' || outcome.status === 'preflight-missing-uvx') {
      return { ...outcome, attempts };
    }
  }
  return {
    status: 'no-oa-url',
    message: `no open-access copy converted (${urls.length} tried)`,
    attempts,
  };
};

const outcomeFor = async (
  deps: Deps,
  parsed: ParsedArgs,
  out: string,
): Promise<Outcome & { attempts?: Attempt[] }> => {
  const { url, file, id } = target(parsed);
  if (id !== undefined) {
    const run = requireRun(deps.files, requireString(parsed, 'run', USAGE));
    return fromCandidate(deps, run, id, out);
  }
  return url === undefined ? fromFile(deps, file ?? '', out) : fromUrl(deps, url, out);
};

export const runFulltextConvert = async (argv: readonly string[], deps: Deps): Promise<number> => {
  if (
    printHelpIfRequested(
      argv,
      USAGE,
      deps.output,
      'fulltext-convert --run .tmp/perform-literature-review/my-topic/root --id S3 --out .tmp/perform-literature-review/.work/s3.md',
      'fulltext-convert --url https://example.org/paper.pdf --out .tmp/perform-literature-review/.work/paper.md',
    )
  ) {
    return 0;
  }
  const parsed = parseArgs(argv);
  const out = requireString(parsed, 'out', USAGE);
  if (!out.endsWith('.md')) throw usageError('--out must end with .md');
  const outcome = await outcomeFor(deps, parsed, out);
  deps.output.out(`${JSON.stringify({ ...outcome, out: outcome.status === 'ok' ? out : null })}\n`);
  if (outcome.status === 'ok') return 0;
  return outcome.status === 'preflight-missing-uvx' ? 4 : 1;
};
