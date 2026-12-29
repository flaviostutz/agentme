// Run-to-run comparison of two plans (agentme-edr-policy-021 rule 11): a new action is matched to
// a previous one by the overlap of the findings it closes and keeps the previous key.
import type { Action } from '../shared/skill-commons';

import { isPlaceholder } from './plan';

export const MIN_OVERLAP = 0.5;

export type Comparison = {
  // The current actions with the kept keys, `change` and `changelog`.
  actions: Action[];
  // Previous actions that have no counterpart any more.
  resolved: Action[];
};

const findingKeys = (action: Action): Set<string> =>
  new Set(action.findings.map((ref) => `${ref.producer}:${ref.key}`));

const overlap = (a: Action, b: Action): number => {
  const left = findingKeys(a);
  const right = findingKeys(b);
  const shared = [...left].filter((item) => right.has(item)).length;
  return shared / Math.max(left.size, right.size, 1);
};

// Identifies the run in the changelog entries: "date (run): text".
export type Stamp = { date: string; run: string };

const entryOf = (stamp: Stamp | undefined, text: string): string =>
  stamp === undefined ? text : `${stamp.date} (${stamp.run}): ${text}`;

const TRACKED: { name: string; read: (action: Action) => string }[] = [
  { name: 'title', read: (action) => action.title },
  { name: 'support_group', read: (action) => action.support_group ?? '-' },
  { name: 'severity', read: (action) => action.severity ?? '-' },
  { name: 'urgency', read: (action) => action.urgency ?? '-' },
  { name: 'effort_days', read: (action) => String(action.effort_days ?? '-') },
  { name: 'complexity', read: (action) => action.complexity ?? '-' },
  { name: 'target date', read: (action) => action.target?.date ?? '-' },
  { name: 'description', read: (action) => action.description ?? '-' },
  {
    name: 'dependencies',
    read: (action) => [...(action.depends_on ?? [])].sort().join(', '),
  },
  {
    name: 'findings',
    read: (action) => [...findingKeys(action)].sort().join(', '),
  },
];

const changesOf = (previous: Action, current: Action): string[] =>
  TRACKED.flatMap(({ name, read }) => {
    const before = read(previous);
    const after = read(current);
    if (before === after) return [];
    return name === 'description' || name === 'title' || name === 'dependencies'
      ? [`${name} changed`]
      : [`${name}: ${before} -> ${after}`];
  });

type Pair = { current: number; previous: number; score: number };

const bestPairs = (previous: readonly Action[], current: readonly Action[]): Pair[] => {
  const scored = current.flatMap((action, c) =>
    previous.map((before, p) => ({
      current: c,
      previous: p,
      score:
        before.key === action.key
          ? 2
          : overlap(before, action) + (before.title === action.title ? 0.01 : 0),
    })),
  );
  const taken = { current: new Set<number>(), previous: new Set<number>() };
  return scored
    .filter((pair) => pair.score >= MIN_OVERLAP)
    .sort((a, b) => b.score - a.score || a.current - b.current)
    .filter((pair) => {
      if (taken.current.has(pair.current) || taken.previous.has(pair.previous)) return false;
      taken.current.add(pair.current);
      taken.previous.add(pair.previous);
      return true;
    });
};

const uniqueKey = (key: string, used: Set<string>): string => {
  if (!used.has(key)) return key;
  const next = (n: number): string => (used.has(`${key}-${n}`) ? next(n + 1) : `${key}-${n}`);
  return next(2);
};

// The previous changelog is carried forward, newest entry first.
export const compareActions = (
  previous: readonly Action[],
  current: readonly Action[],
  stamp?: Stamp,
): Comparison => {
  const pairs = bestPairs(previous, current);
  const matchOf = new Map(pairs.map((pair) => [pair.current, pair.previous]));
  const used = new Set(pairs.map((pair) => previous[pair.previous].key));
  const remap = new Map<string, string>();
  const keys = current.map((action, index) => {
    const matched = matchOf.get(index);
    const key = matched === undefined ? uniqueKey(action.key, used) : previous[matched].key;
    used.add(key);
    remap.set(action.key, key);
    return key;
  });
  const rename = (list: string[] | undefined): string[] | undefined =>
    list?.map((key) => remap.get(key) ?? key);
  const actions = current.map((action, index) => {
    const matched = matchOf.get(index);
    const rest = Object.fromEntries(
      Object.entries(action).filter(([name]) => name !== 'changelog'),
    ) as Action;
    const base: Action = {
      ...rest,
      key: keys[index],
      ...(action.depends_on === undefined ? {} : { depends_on: rename(action.depends_on) }),
      ...(action.related === undefined ? {} : { related: rename(action.related) }),
      ...(action.unblocks === undefined ? {} : { unblocks: rename(action.unblocks) }),
      ...(action.raised_from === undefined
        ? {}
        : { raised_from: remap.get(action.raised_from) ?? action.raised_from }),
    };
    const created = { changelog: [entryOf(stamp, 'created')] };
    // A placeholder is listed only in the full plan, so it is never "new".
    if (matched === undefined)
      return isPlaceholder(action)
        ? { ...base, ...created }
        : { ...base, change: 'new' as const, ...created };
    const before = previous[matched];
    const changes = changesOf(before, base);
    const carried = before.changelog ?? [];
    return changes.length === 0
      ? {
          ...base,
          change: 'unchanged' as const,
          ...(carried.length === 0 ? {} : { changelog: carried }),
        }
      : {
          ...base,
          change: 'changed' as const,
          changelog: [entryOf(stamp, changes.join('; ')), ...carried],
        };
  });
  const matchedPrevious = new Set(pairs.map((pair) => pair.previous));
  return {
    actions,
    resolved: previous.filter((item, index) => !matchedPrevious.has(index) && !isPlaceholder(item)),
  };
};
