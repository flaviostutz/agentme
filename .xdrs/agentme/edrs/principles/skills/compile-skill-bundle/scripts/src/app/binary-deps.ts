import { PACKAGE_NAMES } from '../shared/constants';
import { usageError } from '../shared/errors';

export type BinaryDep = {
  command: string;
  minVersion?: string;
  // Install name for mise and Homebrew.
  pkg: string;
};

const BINARY_PATTERN = /^([\w.+-]+)(?:>=([\d][\w.]*))?(?:=([\w.@/+-]+))?$/;

// Syntax: `command`, `command>=version`, `command=package` or both (agentme-edr-006 rule 02).
export const parseBinaryDep = (entry: string): BinaryDep => {
  const match = BINARY_PATTERN.exec(entry.trim());
  if (!match)
    throw usageError(`invalid binary-deps entry "${entry}": expected command[>=version][=package]`);
  const [, command, minVersion, pkg] = match;
  return {
    command,
    ...(minVersion ? { minVersion } : {}),
    pkg: pkg ?? PACKAGE_NAMES[command] ?? command,
  };
};

const versionParts = (version: string): readonly number[] =>
  version.split('.').map((part) => Number.parseInt(part, 10) || 0);

// Keeps the highest minimum version per command; the first package name wins.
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
