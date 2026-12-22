import path from 'node:path';

import { MAX_LOGS, MAX_LOG_BYTES } from '../shared/constants';
import { usageError } from '../shared/errors';
import { printHelpIfRequested } from '../shared/skill-commons';

import { optionalString, parseArgs, requireString, type ParsedArgs } from './args';
import { excerptOf, parseExcerptOptions } from './log-excerpt';
import { errorText, readTimeline, stageNameOf, type TimelineRecord } from './pipelines';
import type { Deps } from './ports';
import { restArgs } from './rest';
import { parseRunUrl, type RunRef } from './urls';

const USAGE =
  'run-logs-get --run-url <url> (--log-ids <id,id,...> | --step <name> [--stage <name>]) [--output-dir <dir>] [--grep <regex>] [--tail <n> | --max-lines <n>]';
const LOG_ROOT = '.tmp/get-azure-devops-contents';

const parseLogIds = (raw: string): number[] => {
  const parts = raw.split(',').map((part) => part.trim());
  if (parts.some((part) => !/^\d+$/.test(part))) {
    throw usageError('--log-ids must be a comma-separated list of numbers');
  }
  const ids = [...new Set(parts.map(Number))];
  if (ids.length > MAX_LOGS) throw usageError(`--log-ids accepts at most ${MAX_LOGS} ids`);
  return ids;
};

type Target = { id?: number; step?: string; error?: string };

// Resolves --step to one timeline record; several matches are an error, never a guess.
const stepTarget = async (
  parsed: ParsedArgs,
  ref: RunRef,
  step: string,
  deps: Deps,
): Promise<Target> => {
  const stage = optionalString(parsed, 'stage')?.toLowerCase();
  const records = await readTimeline(deps.az, ref, ref.runId);
  const byId = new Map(records.map((record) => [record.id, record]));
  const found = records.filter(
    (record) =>
      record.name.toLowerCase() === step.toLowerCase() &&
      (stage === undefined || (stageNameOf(record, byId) ?? '').toLowerCase() === stage),
  );
  if (found.length === 0) throw usageError(`no timeline record named "${step}" in this run`);
  if (found.length > 1) {
    const list = found.map((record) => describeMatch(record, byId)).join('; ');
    throw usageError(
      `step "${step}" matches ${found.length} records: ${list}; narrow with --stage or use --log-ids`,
    );
  }
  const logId = found[0]?.log?.id;
  return logId === undefined ? { step, error: 'step has no log' } : { id: logId, step };
};

const describeMatch = (record: TimelineRecord, byId: Map<string, TimelineRecord>): string => {
  const parent = record.parentId === null ? undefined : byId.get(record.parentId ?? '');
  const where = [stageNameOf(record, byId), parent?.type === 'Job' ? parent.name : undefined]
    .filter((part) => part !== undefined)
    .join('/');
  return `${where || record.type} log ${record.log?.id ?? 'none'}`;
};

const targetsOf = async (parsed: ParsedArgs, ref: RunRef, deps: Deps): Promise<Target[]> => {
  const rawIds = optionalString(parsed, 'log-ids');
  const step = optionalString(parsed, 'step');
  if ((rawIds === undefined) === (step === undefined)) throw usageError(`Usage: ${USAGE}`);
  if (rawIds !== undefined) return parseLogIds(rawIds).map((id) => ({ id }));
  return [await stepTarget(parsed, ref, step ?? '', deps)];
};

// Downloads the chosen logs of a run (by id, or by step name) into a folder under .tmp; flags add a filtered excerpt.
export const runRunLogsGet = async (argv: readonly string[], deps: Deps): Promise<number> => {
  if (
    printHelpIfRequested(
      argv,
      USAGE,
      deps.output,
      'run-logs-get --run-url "https://dev.azure.com/contoso/Widgets/_build/results?buildId=9001" --step Deploy --grep error',
    )
  )
    return 0;
  const parsed = parseArgs(argv);
  const ref = parseRunUrl(requireString(parsed, 'run-url', USAGE));
  const excerptOptions = parseExcerptOptions(parsed);
  const dir = path.posix.normalize(
    optionalString(parsed, 'output-dir') ??
      `${LOG_ROOT}/${ref.org}-${ref.projectName}-${ref.runId}`,
  );
  const inside = dir === LOG_ROOT || dir.startsWith(`${LOG_ROOT}/`);
  if (!inside || dir.split('/').includes('..')) {
    throw usageError(`--output-dir must be inside ${LOG_ROOT}/`);
  }
  const targets = await targetsOf(parsed, ref, deps);
  deps.files.mkdirp(dir);
  const logs: unknown[] = [];
  for (const { id, step, error: targetError } of targets) {
    const label = step === undefined ? {} : { step };
    if (id === undefined) {
      logs.push({ ...label, error: targetError });
      continue;
    }
    const file = `${dir}/log-${id}.txt`;
    try {
      await deps.az.run([
        ...restArgs('GET', `${ref.apiBase}/build/builds/${ref.runId}/logs/${id}`, '7.1'),
        '--output-file',
        file,
      ]);
      const size = deps.files.size(file);
      if (size === undefined) {
        logs.push({ id, ...label, error: 'download produced no file' });
      } else if (size > MAX_LOG_BYTES) {
        deps.files.remove(file);
        logs.push({ id, ...label, error: 'log is larger than 10 MB' });
      } else {
        const found = { id, ...label, path: file, bytes: size };
        if (excerptOptions === undefined) {
          logs.push(found);
        } else {
          const { count, lines, truncated } = excerptOf(deps.files.readText(file), excerptOptions);
          const countKey = excerptOptions.grep === undefined ? 'lines' : 'matches';
          logs.push({ ...found, [countKey]: count, truncated, excerpt: lines });
        }
      }
    } catch (error) {
      logs.push({ id, ...label, error: errorText(error) });
    }
  }
  deps.output.out(
    `${JSON.stringify({ org: ref.org, project: ref.projectName, runId: ref.runId, dir, logs }, null, 2)}\n`,
  );
  return 0;
};
