import { DEFAULT_EXCERPT_LINES, MAX_EXCERPT_LINES } from '../shared/constants';
import { usageError } from '../shared/errors';

import { intOption, optionalString, type ParsedArgs } from './args';

export type ExcerptOptions = {
  grep?: RegExp;
  // Keep the last N lines (tail) or the first N lines (head).
  limit: number;
  from: 'head' | 'tail';
};

export type Excerpt = {
  // Lines left after filtering: matches with --grep, all lines otherwise.
  count: number;
  lines: string[];
  truncated: boolean;
};

const ANSI = /\u001B\[[\d;?]*[ -/]*[@-~]/g;

// Returns undefined when no excerpt flag is given, so a plain download keeps its small output.
export const parseExcerptOptions = (parsed: ParsedArgs): ExcerptOptions | undefined => {
  const pattern = optionalString(parsed, 'grep');
  const hasTail = parsed['tail'] !== undefined;
  const hasMax = parsed['max-lines'] !== undefined;
  if (hasTail && hasMax) throw usageError('--tail and --max-lines cannot be used together');
  if (pattern === undefined && !hasTail && !hasMax) return undefined;
  const bounds = { min: 1, max: MAX_EXCERPT_LINES, fallback: DEFAULT_EXCERPT_LINES };
  let grep: RegExp | undefined;
  try {
    grep = pattern === undefined ? undefined : new RegExp(pattern, 'i');
  } catch {
    throw usageError(`--grep is not a valid regular expression: ${pattern}`);
  }
  return {
    grep,
    limit: intOption(parsed, hasTail ? 'tail' : 'max-lines', bounds),
    from: hasTail ? 'tail' : 'head',
  };
};

// ANSI codes are always removed; the downloaded file keeps the raw text.
export const excerptOf = (text: string, options: ExcerptOptions): Excerpt => {
  const all = text.replaceAll(ANSI, '').split(/\r?\n/);
  if (all.at(-1) === '') all.pop();
  const kept = options.grep === undefined ? all : all.filter((line) => options.grep?.test(line));
  const lines = options.from === 'tail' ? kept.slice(-options.limit) : kept.slice(0, options.limit);
  return { count: kept.length, lines, truncated: kept.length > lines.length };
};
