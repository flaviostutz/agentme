import path from 'node:path';

import { usageError } from '../shared/errors';

import { parseArgs, printHelpIfRequested, requireString } from './args';
import { dedupeKeys, loadMergeLog, mergeDrafts, recordMerge, signatureOf } from './candidates';
import {
  type AppraisalEntry,
  type Candidate,
  dataFile,
  latestScreening,
  loadAppraisal,
  loadCandidates,
  loadScreening,
  readJsonFile,
  requireRun,
  type ScreeningEntry,
  writeJsonFile,
} from './model';
import type { Deps } from './ports';
import type { ScoreReport } from './scoring';

const USAGE = 'child-import --run <parent-node-dir> --child <child-node-dir>';

export type Mapping = { child: string; parent: string; added: boolean; reincluded: boolean };

const findByKeys = (
  candidates: readonly Candidate[],
  keys: readonly string[],
): Candidate | undefined =>
  candidates.find((candidate) => dedupeKeys(candidate).some((key) => keys.includes(key)));

const withoutId = (candidate: Candidate): Omit<Candidate, 'id'> =>
  Object.fromEntries(Object.entries(candidate).filter(([key]) => key !== 'id')) as Omit<
    Candidate,
    'id'
  >;

// Child included sources join the parent so the parent consensus counts them (graph rule).
export const runChildImport = (argv: readonly string[], deps: Deps): number => {
  if (
    printHelpIfRequested(
      argv,
      USAGE,
      deps.output,
      'child-import --run .tmp/perform-literature-review/my-topic/root --child .tmp/perform-literature-review/my-topic/child-1',
    )
  ) {
    return 0;
  }
  const parsed = parseArgs(argv);
  const run = requireRun(deps.files, requireString(parsed, 'run', USAGE));
  const childDir = requireRun(deps.files, requireString(parsed, 'child', USAGE));
  const childSlug = path.basename(childDir);
  const scoresFile = dataFile(childDir, 'scores');
  if (!deps.files.exists(scoresFile))
    throw usageError(`child ${childSlug} has no scores.json; finish it first`);
  const childScores = readJsonFile(deps.files, scoresFile, undefined) as ScoreReport;
  const childIncluded = new Map(childScores.sources.map((source) => [source.id, source]));
  const childCandidates = loadCandidates(deps.files, childDir).filter((candidate) =>
    childIncluded.has(candidate.id),
  );
  const childAppraisal = loadAppraisal(deps.files, childDir);

  const parentCandidates = loadCandidates(deps.files, run);
  const drafts = childCandidates.map((candidate) => ({
    ...withoutId(candidate),
    origin: 'child' as const,
    originDetail: childSlug,
  }));
  const result = mergeDrafts(parentCandidates, drafts);

  const screening: ScreeningEntry[] = loadScreening(deps.files, run);
  const latest = latestScreening(screening);
  const appraisal = loadAppraisal(deps.files, run);
  const mappings: Mapping[] = [];
  for (const child of childCandidates) {
    const parent = findByKeys(parentCandidates, dedupeKeys(child));
    if (parent === undefined) continue;
    const prior = latest.get(parent.id);
    const added = prior === undefined;
    // The child included this source, so a parent exclusion must not hide its evidence.
    const reincluded = prior?.decision === 'exclude';
    mappings.push({ child: child.id, parent: parent.id, added, reincluded });
    if (added || reincluded) {
      screening.push({
        id: parent.id,
        decision: 'include',
        stage: prior === undefined || prior.stage === 'title' ? 'abstract' : prior.stage,
        relevance: childIncluded.get(child.id)?.relevance ?? 'peripheral',
        reason: null,
      });
    }
    const childEntry = childAppraisal.get(child.id);
    if (childEntry !== undefined && !appraisal.has(parent.id))
      appraisal.set(parent.id, { ...childEntry, id: parent.id } satisfies AppraisalEntry);
  }

  const log = recordMerge(loadMergeLog(deps, run), {
    ...result,
    signature: signatureOf('child', childSlug, 0, drafts),
    origin: 'child',
    detail: childSlug,
    round: 0,
  });
  writeJsonFile(deps.files, dataFile(run, 'candidates'), parentCandidates);
  writeJsonFile(deps.files, dataFile(run, 'merge-log'), log);
  writeJsonFile(deps.files, dataFile(run, 'screening'), screening);
  writeJsonFile(deps.files, dataFile(run, 'appraisal'), [...appraisal.values()]);
  deps.output.out(`${JSON.stringify({ status: 'ok', child: childSlug, ...result, mappings })}\n`);
  return 0;
};
