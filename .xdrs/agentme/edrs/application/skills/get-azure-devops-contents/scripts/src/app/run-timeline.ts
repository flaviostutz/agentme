import { optionalString, parseArgs, requireString } from './args';
import { readTimeline, runWebUrl, stageNameOf, treeOrder } from './pipelines';
import type { Deps } from './ports';
import { parseRunUrl } from './urls';

const USAGE = 'run-timeline --run-url <url> [--stage <name>]';

// Lists the stages, jobs and tasks of a run with their results and log ids (feed log ids to run-logs-get).
export const runRunTimeline = async (argv: readonly string[], deps: Deps): Promise<number> => {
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
  deps.output.out(
    `${JSON.stringify({ url: runWebUrl(ref, ref.runId), org: ref.org, project: ref.projectName, runId: ref.runId, count: rows.length, records: rows }, null, 2)}\n`,
  );
  return 0;
};
