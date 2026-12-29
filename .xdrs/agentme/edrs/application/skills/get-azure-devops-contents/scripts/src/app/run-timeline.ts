import { printHelpIfRequested } from '../shared/skill-commons';

import { enumOption, optionalString, parseArgs, requireString } from './args';
import { readTimeline, runWebUrl, stageNameOf, treeOrder, type TimelineRecord } from './pipelines';
import type { Deps } from './ports';
import { parseRunUrl } from './urls';

const USAGE = 'run-timeline --run-url <url> [--stage <name>] [--format json|table]';

type Row = {
  type: string;
  stage: string | null;
  name: string;
  id: string;
  result: string | null;
  logId: number | null;
};

// One line per task with its stage, job, result and log id, ready to read without extra formatting.
const tableOf = (rows: readonly Row[], byId: ReadonlyMap<string, TimelineRecord>): string => {
  const cells = rows
    .filter((row) => row.type === 'Task')
    .map((row) => {
      const parent = byId.get(byId.get(row.id)?.parentId ?? '');
      return [
        row.stage ?? '-',
        parent?.type === 'Job' ? parent.name : '-',
        row.name,
        row.result ?? '-',
        String(row.logId ?? '-'),
      ];
    });
  const table = [['STAGE', 'JOB', 'STEP', 'RESULT', 'LOG'], ...cells];
  const widths =
    table[0]?.map((_, col) => Math.max(...table.map((line) => line[col]?.length ?? 0))) ?? [];
  return `${table
    .map((line) =>
      line
        .map((cell, col) => cell.padEnd(widths[col] ?? 0))
        .join('  ')
        .trimEnd(),
    )
    .join('\n')}\n`;
};

// Lists the stages, jobs and tasks of a run with their results and log ids (feed log ids to run-logs-get).
export const runRunTimeline = async (argv: readonly string[], deps: Deps): Promise<number> => {
  if (
    printHelpIfRequested(
      argv,
      USAGE,
      deps.output,
      'run-timeline --run-url "https://dev.azure.com/contoso/Widgets/_build/results?buildId=9001" --format table',
    )
  )
    return 0;
  const parsed = parseArgs(argv);
  const ref = parseRunUrl(requireString(parsed, 'run-url', USAGE));
  const stageFilter = optionalString(parsed, 'stage')?.toLowerCase();
  const records = await readTimeline(deps.az, ref, ref.runId);
  const byId = new Map(records.map((record) => [record.id, record]));
  const rows = treeOrder(records)
    .filter((record) => ['Stage', 'Job', 'Task'].includes(record.type))
    .map((record) => ({ record, stage: stageNameOf(record, byId) }))
    .filter(({ stage }) => stageFilter === undefined || (stage ?? '').toLowerCase() === stageFilter)
    .map(({ record, stage }) => ({
      type: record.type,
      stage,
      name: record.name,
      identifier: record.identifier ?? null,
      parentId: record.parentId ?? null,
      id: record.id,
      state: record.state ?? null,
      result: record.result ?? null,
      startTime: record.startTime ?? null,
      finishTime: record.finishTime ?? null,
      attempt: record.attempt ?? null,
      logId: record.log?.id ?? null,
      errorCount: record.errorCount ?? 0,
      warningCount: record.warningCount ?? 0,
    }));
  if (enumOption(parsed, 'format', ['json', 'table']) === 'table') {
    deps.output.out(tableOf(rows, byId));
    return 0;
  }
  deps.output.out(
    `${JSON.stringify({ url: runWebUrl(ref, ref.runId), org: ref.org, project: ref.projectName, runId: ref.runId, count: rows.length, records: rows }, null, 2)}\n`,
  );
  return 0;
};
