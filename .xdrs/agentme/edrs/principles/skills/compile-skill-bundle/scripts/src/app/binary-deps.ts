import { usageError } from '../shared/errors';

export type BinaryDep = {
  command: string;
  minVersion?: string;
};

const BINARY_PATTERN = /^([A-Za-z0-9][\w.+-]*)(?:>=(\d+(?:\.\d+){0,2}))?$/;

// Syntax of _core-adr-policy-025 rule 05: `command` or `command>=version` (one to three numeric parts).
export const parseBinaryDep = (entry: string): BinaryDep => {
  const match = BINARY_PATTERN.exec(entry.trim());
  if (!match)
    throw usageError(
      `invalid deps-bin entry "${entry}": expected command[>=MAJOR[.MINOR[.PATCH]]]`,
    );
  const [, command, minVersion] = match;
  return { command, ...(minVersion ? { minVersion } : {}) };
};

// The entry as written in the metadata, for the generated Pre-flight.
export const formatBinaryDep = (dep: BinaryDep): string =>
  dep.minVersion ? `${dep.command}>=${dep.minVersion}` : dep.command;

const versionParts = (version: string): readonly number[] =>
  version.split('.').map((part) => Number.parseInt(part, 10) || 0);

// Keeps the highest minimum version per command (core rule 05: unique per command inside one skill, merged across skills).
export const mergeBinaryDeps = (lists: readonly (readonly BinaryDep[])[]): readonly BinaryDep[] => {
  const merged = lists.flat().reduce((acc, dep) => {
    const known = acc.get(dep.command);
    if (!known) return new Map([...acc, [dep.command, dep]]);
    const higher = isHigher(dep.minVersion, known.minVersion) ? dep.minVersion : known.minVersion;
    return new Map([
      ...acc,
      [dep.command, { ...known, ...(higher ? { minVersion: higher } : {}) }],
    ]);
  }, new Map<string, BinaryDep>());
  return [...merged.values()];
};

const isHigher = (candidate: string | undefined, current: string | undefined): boolean => {
  if (!candidate) return false;
  if (!current) return true;
  const [left, right] = [versionParts(candidate), versionParts(current)];
  const length = Math.max(left.length, right.length);
  const diff = Array.from({ length }, (_, index) => (left[index] ?? 0) - (right[index] ?? 0)).find(
    (value) => value !== 0,
  );
  return (diff ?? 0) > 0;
};
