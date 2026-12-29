import { printHelpIfRequested } from '../shared/skill-commons';

import { parseArgs, requireString } from './args';
import { displayName, readTimeline, runWebUrl, stageNameOf } from './pipelines';
import type { Deps } from './ports';
import { restValues } from './rest';
import { parseRunUrl } from './urls';

const USAGE = 'run-approvals-list --run-url <url>';

type Approval = {
  id: string;
  status?: string;
  instructions?: string;
  minRequiredApprovers?: number;
  executionOrder?: string;
  createdOn?: string;
  lastModifiedOn?: string;
  steps?: {
    assignedApprover?: unknown;
    actualApprover?: unknown;
    status?: string;
    comment?: string;
    order?: number;
    lastModifiedOn?: string;
  }[];
};

// Lists the approvals and other checks that gate the stages of a run, found through the run timeline.
export const runRunApprovalsList = async (argv: readonly string[], deps: Deps): Promise<number> => {
  if (
    printHelpIfRequested(
      argv,
      USAGE,
      deps.output,
      'run-approvals-list --run-url "https://dev.azure.com/contoso/Widgets/_build/results?buildId=9001"',
    )
  )
    return 0;
  const ref = parseRunUrl(requireString(parseArgs(argv), 'run-url', USAGE));
  const records = await readTimeline(deps.az, ref, ref.runId);
  const byId = new Map(records.map((record) => [record.id, record]));
  const approvalRecords = records.filter((record) => record.type === 'Checkpoint.Approval');
  const checks = records
    .filter(
      (record) => record.type.startsWith('Checkpoint.') && record.type !== 'Checkpoint.Approval',
    )
    .map((record) => ({
      type: record.type,
      name: record.name,
      stage: stageNameOf(record, byId),
      state: record.state ?? null,
      result: record.result ?? null,
    }));
  const ids = approvalRecords.flatMap((record) => (record.identifier ? [record.identifier] : []));
  const approvals =
    ids.length === 0
      ? []
      : await restValues<Approval>(
          deps.az,
          `${ref.apiBase}/pipelines/approvals?approvalIds=${ids.join(',')}&$expand=steps`,
        );
  const stageById = new Map(
    approvalRecords.map((record) => [record.identifier ?? '', stageNameOf(record, byId)]),
  );
  const output = {
    url: runWebUrl(ref, ref.runId),
    org: ref.org,
    project: ref.projectName,
    runId: ref.runId,
    approvals: approvals.map((approval) => ({
      id: approval.id,
      stage: stageById.get(approval.id) ?? null,
      status: approval.status ?? null,
      instructions: approval.instructions ?? null,
      minRequiredApprovers: approval.minRequiredApprovers ?? null,
      executionOrder: approval.executionOrder ?? null,
      createdOn: approval.createdOn ?? null,
      lastModifiedOn: approval.lastModifiedOn ?? null,
      steps: (approval.steps ?? []).map((step) => ({
        order: step.order ?? null,
        assignedApprover: displayName(step.assignedApprover),
        actualApprover: displayName(step.actualApprover),
        status: step.status ?? null,
        comment: step.comment ?? null,
        lastModifiedOn: step.lastModifiedOn ?? null,
      })),
    })),
    checks,
  };
  deps.output.out(`${JSON.stringify(output, null, 2)}\n`);
  return 0;
};
