import path from 'node:path';

import { MAX_LOGS, MAX_LOG_BYTES } from '../shared/constants';
import { usageError } from '../shared/errors';

import { optionalString, parseArgs, requireString } from './args';
import { errorText } from './pipelines';
import type { Deps } from './ports';
import { restArgs } from './rest';
import { parseRunUrl } from './urls';

const USAGE = 'run-logs-get --run-url <url> --log-ids <id,id,...> [--output-dir <dir>]';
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

// Downloads the chosen logs of a run (ids come from run-timeline) into a folder under .tmp.
export const runRunLogsGet = async (argv: readonly string[], deps: Deps): Promise<number> => {
  const parsed = parseArgs(argv);
  const ref = parseRunUrl(requireString(parsed, 'run-url', USAGE));
  const ids = parseLogIds(requireString(parsed, 'log-ids', USAGE));
  const dir = path.posix.normalize(
    optionalString(parsed, 'output-dir') ??
      `${LOG_ROOT}/${ref.org}-${ref.projectName}-${ref.runId}`,
  );
  const inside = dir === LOG_ROOT || dir.startsWith(`${LOG_ROOT}/`);
  if (!inside || dir.split('/').includes('..')) {
    throw usageError(`--output-dir must be inside ${LOG_ROOT}/`);
  }
  deps.files.mkdirp(dir);
  const logs: unknown[] = [];
  for (const id of ids) {
    const file = `${dir}/log-${id}.txt`;
    try {
      await deps.az.run([
        ...restArgs('GET', `${ref.apiBase}/build/builds/${ref.runId}/logs/${id}`, '7.1'),
        '--output-file',
        file,
      ]);
      const size = deps.files.size(file);
      if (size === undefined) {
        logs.push({ id, error: 'download produced no file' });
      } else if (size > MAX_LOG_BYTES) {
        deps.files.remove(file);
        logs.push({ id, error: 'log is larger than 10 MB' });
      } else {
        logs.push({ id, path: file, bytes: size });
      }
    } catch (error) {
      logs.push({ id, error: errorText(error) });
    }
  }
  deps.output.out(
    `${JSON.stringify({ org: ref.org, project: ref.projectName, runId: ref.runId, dir, logs }, null, 2)}\n`,
  );
  return 0;
};
