import { HINTS_FILE } from '../shared/constants';
import { usageError } from '../shared/errors';
import { buildStandardFile, HINT_CAPS } from '../shared/skill-commons';
import type { ActionHint, ActionHintsFile } from '../shared/skill-commons';

import { parseArgs, requireValue } from './args';
import { cutText, oneLine } from './hint-rules';
import { joinPath } from './files';
import type { Command, Deps } from './ports';
import { loadRun } from './run';

export const FETCH_USAGE =
  'fetch-hints.ts --out-dir <run-dir> --provider <command with {key}> [--keys <producer:key,...>]';

const PROVIDER_TIMEOUT_MS = 600_000;

// What a provider prints on stdout for one finding.
type ProviderResult = {
  status?: string;
  reason?: string;
  facts?: unknown;
  links?: unknown;
  files?: unknown;
};

// Splits the provider command into words; double quotes keep a word with spaces together.
const wordsOf = (command: string): string[] =>
  [...command.matchAll(/"([^"]*)"|(\S+)/gu)].map((match) => match[1] ?? match[2]);

const textsOf = (value: unknown, max: number): string[] =>
  Array.isArray(value)
    ? value
        .filter((item): item is string => typeof item === 'string')
        .map((item) => cutText(oneLine(item)))
        .slice(0, max)
    : [];

const failed = (hint: ActionHint, reason: string): ActionHint => ({
  key: hint.key,
  title: hint.title,
  status: 'failed',
  reason: cutText(oneLine(reason)) || 'no reason given',
  ...(hint.facts === undefined ? {} : { facts: hint.facts }),
  ...(hint.tips === undefined ? {} : { tips: hint.tips }),
});

// The hint after the provider answered: its facts follow the ones from the rules, within the caps.
const merged = (hint: ActionHint, text: string): ActionHint => {
  let result: ProviderResult;
  try {
    result = JSON.parse(text) as ProviderResult;
  } catch {
    return failed(hint, 'the provider did not print JSON');
  }
  if (result.status === 'failed') return failed(hint, result.reason ?? 'the provider failed');
  const facts = [...(hint.facts ?? []), ...textsOf(result.facts, HINT_CAPS.facts)].slice(
    0,
    HINT_CAPS.facts,
  );
  const links = textsOf(result.links, HINT_CAPS.links);
  const files = textsOf(result.files, HINT_CAPS.files);
  return {
    key: hint.key,
    title: hint.title,
    status: 'fetched',
    ...(facts.length > 0 ? { facts } : {}),
    ...(hint.tips === undefined ? {} : { tips: hint.tips }),
    ...(links.length > 0 ? { links } : {}),
    ...(files.length > 0 ? { files } : {}),
  };
};

const askProvider = async (
  deps: Deps,
  hint: ActionHint,
  words: readonly string[],
): Promise<ActionHint> => {
  const [program, ...args] = words.map((word) => word.replaceAll('{key}', hint.key));
  const result = await deps.run(program, args, deps.cwd, PROVIDER_TIMEOUT_MS);
  return result.code === 0
    ? merged(hint, result.stdout)
    : failed(hint, (result.stderr || result.stdout).trim().split('\n').at(-1) ?? '');
};

// Runs the provider once per finding with a `pending` hint (or per `--keys`) and writes the file after each
// one, so an interrupted run resumes: fetched and skipped hints are never fetched again. A provider that
// fails makes that hint `failed` and the run goes on; the command still exits 0.
export const runFetchHints: Command = async (argv, deps) => {
  const args = parseArgs(argv, { values: ['out-dir', 'provider', 'keys'] });
  const run = await loadRun(deps, requireValue(args, 'out-dir'));
  const words = wordsOf(requireValue(args, 'provider'));
  if (words.length === 0) throw usageError('--provider needs a command');
  const path = joinPath(run.dir, HINTS_FILE);
  if (!(await deps.store.exists(path)))
    throw usageError(`${path} does not exist: run prepare-hints first`);
  let file = (await deps.store.readStandard(path, 'action-hints')) as ActionHintsFile;
  const keys =
    args.values.keys?.split(',').map((key) => key.trim()) ??
    file.records.filter((hint) => hint.status !== 'fetched').map((hint) => hint.key);

  const counts = { fetched: 0, failed: 0, skipped: 0 };
  for (const key of keys) {
    const hint = file.records.find((item) => item.key === key);
    if (hint === undefined || !run.pending.has(key)) {
      deps.out(`warning: ${key} is not a finding with a hint in ${HINTS_FILE}; ignored\n`);
      continue;
    }
    if (hint.status === 'skipped') {
      counts.skipped += 1;
      continue;
    }
    if (hint.status === 'fetched') {
      counts.fetched += 1;
      continue;
    }
    const updated = await askProvider(deps, hint, words);
    counts[updated.status === 'failed' ? 'failed' : 'fetched'] += 1;
    file = buildStandardFile<ActionHint>({
      kind: 'action-hints',
      generator: file.generator,
      generatedAt: deps.now().toISOString(),
      scope: file.scope,
      warnings: file.warnings,
      records: file.records.map((item) => (item.key === key ? updated : item)),
      ...(file.provider === undefined ? {} : { provider: file.provider }),
    });
    await deps.store.writeStandard(path, file);
  }
  deps.out(
    [
      `hints: ${counts.fetched} fetched, ${counts.failed} failed, ${counts.skipped} skipped in ${path}`,
      counts.failed > 0
        ? 'failed hints keep the run going: fix the cause named in each reason and run fetch-hints again for them'
        : 'run refine and build again so actions.md shows the hints',
      '',
    ].join('\n'),
  );
  return 0;
};
