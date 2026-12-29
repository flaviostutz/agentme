// The optional action-hints.json of a run folder (agentme-edr-021 rule 14): read, checked against
// the plan and turned into warnings. Hints are data: nothing here runs or follows their text.
import { HINTS_FILE } from '../shared/constants';
import { usageError } from '../shared/errors';
import { isStandardFileError } from '../shared/skill-commons';
import type { ActionHint, ActionHintsFile } from '../shared/skill-commons';
import type { CandidateFinding } from '../shared/types';

import { joinPath, refId } from './files';
import type { Deps } from './ports';

export type Hints = {
  // Without the file there are no hints and the plan is built as before.
  file?: ActionHintsFile;
  // Hints by `producer:key` of a finding of the plan.
  byRef: ReadonlyMap<string, ActionHint>;
  warnings: string[];
};

const NO_HINTS: Hints = { byRef: new Map(), warnings: [] };

// An invalid file or an unknown schema_version exits with code 2.
const readHintsFile = async (deps: Deps, path: string): Promise<ActionHintsFile> => {
  try {
    return (await deps.store.readStandard(path, 'action-hints')) as ActionHintsFile;
  } catch (error) {
    if (!isStandardFileError(error)) throw error;
    throw usageError(`${HINTS_FILE} cannot be used:\n${error.message}`);
  }
};

export const loadHints = async (
  deps: Deps,
  dir: string,
  pending: ReadonlyMap<string, CandidateFinding>,
): Promise<Hints> => {
  const path = joinPath(dir, HINTS_FILE);
  if (!(await deps.store.exists(path))) return NO_HINTS;
  const file = await readHintsFile(deps, path);
  const known = file.records.filter((hint) => pending.has(hint.key));
  const unknown = file.records.filter((hint) => !pending.has(hint.key));
  return {
    file,
    byRef: new Map(known.map((hint) => [hint.key, hint])),
    warnings: [
      ...file.warnings,
      ...unknown.map(
        (hint) =>
          `${HINTS_FILE}: hint ${hint.key} ignored, it is not a pending finding of this plan`,
      ),
    ],
  };
};

// A failed hint is the only status that is a warning; pending is silent.
export const failedWarning = (hints: Hints): string[] => {
  const failed = [...hints.byRef.values()].filter((hint) => hint.status === 'failed').length;
  return failed === 0
    ? []
    : [
        `${failed} finding(s) have failed hints (${HINTS_FILE}); see the Hints column of Related Findings in actions.md and run the hints provider again`,
      ];
};

export const hintWarnings = (hints: Hints): string[] => [
  ...hints.warnings,
  ...failedWarning(hints),
];

// The hint of a finding, without any text for a finding of a sensitive type.
export const hintOf = (
  hints: ReadonlyMap<string, ActionHint>,
  finding: Pick<CandidateFinding, 'producer' | 'key' | 'type'>,
  sensitiveTypes: readonly string[],
): ActionHint | undefined => {
  const hint = hints.get(refId(finding));
  if (hint === undefined) return undefined;
  if (finding.type === undefined || !sensitiveTypes.includes(finding.type)) return hint;
  return {
    key: hint.key,
    title: hint.title,
    status: 'skipped',
    reason: 'sensitive finding, no text is shown',
  };
};

// Findings of the actions whose hints are missing or still pending.
export const withoutHints = (
  hints: Hints,
  refs: readonly { producer: string; key: string }[],
): { producer: string; key: string }[] =>
  refs.filter((ref) => {
    const status = hints.byRef.get(refId(ref))?.status;
    return status === undefined || status === 'pending';
  });
