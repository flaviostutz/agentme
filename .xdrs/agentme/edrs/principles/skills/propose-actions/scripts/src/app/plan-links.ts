// What `build` computes from the links between actions and findings: counts per colour, the
// findings an owner action is related to, the urgency raised by dependents, what an action
// unblocks and the order of the plan (most 🔴, then 🟡, then 🔵, every action after its dependencies).
import type { Action, Urgency } from '../shared/skill-commons';
import type { CandidateFinding } from '../shared/types';

import { refId } from './files';
import { mostUrgent, URGENCY_RANK } from './standard-rules';

export type Counts = { red: number; yellow: number; blue: number };

export const countsOf = (findings: readonly { urgency: Urgency }[]): Counts => ({
  red: findings.filter((item) => item.urgency === 'now').length,
  yellow: findings.filter((item) => item.urgency === 'then').length,
  blue: findings.filter((item) => item.urgency === 'later').length,
});

const addCounts = (a: Counts, b: Counts): Counts => ({
  red: a.red + b.red,
  yellow: a.yellow + b.yellow,
  blue: a.blue + b.blue,
});

export const groupOf = (action: Action, fallback: string): string =>
  action.support_group ?? fallback;

export type Pending = ReadonlyMap<string, CandidateFinding>;

export const ownFindings = (action: Action, pending: Pending): CandidateFinding[] =>
  action.findings.flatMap((ref) => {
    const found = pending.get(refId(ref));
    return found === undefined ? [] : [found];
  });

// The findings that are closed when the action is done: its own and those of the monitor actions
// that depend on it, most urgent first.
export const relatedFindings = (
  action: Action,
  all: readonly Action[],
  pending: Pending,
): CandidateFinding[] => {
  const monitored = all
    .filter((other) => other.kind === 'monitor' && (other.depends_on ?? []).includes(action.key))
    .flatMap((other) => ownFindings(other, pending));
  const seen = new Set<string>();
  return [...ownFindings(action, pending), ...monitored]
    .filter((item) => {
      const id = refId(item);
      if (seen.has(id)) return false;
      seen.add(id);
      return true;
    })
    .sort((a, b) => URGENCY_RANK[a.urgency] - URGENCY_RANK[b.urgency]);
};

// Every action that needs this one, directly or through a chain, in any group.
const dependentsOf = (key: string, actions: readonly Action[]): Action[] => {
  const seen = new Set<string>();
  const queue = [key];
  while (queue.length > 0) {
    const current = queue.shift() ?? '';
    for (const action of actions) {
      if ((action.depends_on ?? []).includes(current) && !seen.has(action.key)) {
        seen.add(action.key);
        queue.push(action.key);
      }
    }
  }
  return actions.filter((action) => seen.has(action.key));
};

const earlierTarget = (actions: readonly Action[]): Action['target'] =>
  actions
    .flatMap((action) => (action.target?.date === undefined ? [] : [action.target]))
    .sort((a, b) => (a.date ?? '').localeCompare(b.date ?? ''))[0];

// An action is raised to the most urgent of the actions that depend on it, and an action without
// findings of its own takes the urgency and the target date of its dependents.
export const linkActions = (actions: readonly Action[], fallback: string): Action[] =>
  actions.map((action) => {
    const dependents = dependentsOf(action.key, actions);
    const others = dependents.filter(
      (dependent) => groupOf(dependent, fallback) !== groupOf(action, fallback),
    );
    const unblocks = others.length === 0 ? {} : { unblocks: others.map((item) => item.key) };
    if (dependents.length === 0) return { ...action, ...unblocks };
    const urgent = mostUrgent(dependents.map((dependent) => dependent.urgency ?? 'later'));
    const own = action.findings.length === 0 ? undefined : (action.urgency ?? 'later');
    const raised = own === undefined || URGENCY_RANK[urgent] < URGENCY_RANK[own];
    const target =
      action.findings.length === 0 && action.target === undefined
        ? earlierTarget(others)
        : action.target;
    return {
      ...action,
      ...unblocks,
      ...(raised
        ? {
            urgency: urgent,
            raised_from: dependents.find((item) => (item.urgency ?? 'later') === urgent)?.key,
          }
        : {}),
      ...(target === undefined ? {} : { target }),
    };
  });

// Groups in the order their findings appear, then the groups that only have actions.
export const groupOrder = (
  pending: Iterable<CandidateFinding>,
  actions: readonly Action[],
  fallback: string,
): string[] => [
  ...new Set([
    ...[...pending].map((item) => item.support_group ?? fallback),
    ...actions.map((action) => groupOf(action, fallback)),
  ]),
];

const weightOf = (action: Action, counts: ReadonlyMap<string, Counts>): number[] => {
  const unblocked = (action.unblocks ?? []).reduce<Counts>(
    (sum, key) => addCounts(sum, counts.get(key) ?? { red: 0, yellow: 0, blue: 0 }),
    counts.get(action.key) ?? { red: 0, yellow: 0, blue: 0 },
  );
  return [unblocked.red, unblocked.yellow, unblocked.blue];
};

const orderGroup = (actions: readonly Action[], counts: ReadonlyMap<string, Counts>): Action[] => {
  const keys = new Set(actions.map((action) => action.key));
  const weights = new Map(actions.map((action) => [action.key, weightOf(action, counts)]));
  const byWeight = (a: Action, b: Action): number => {
    const [wa, wb] = [weights.get(a.key) ?? [], weights.get(b.key) ?? []];
    const diff = [0, 1, 2]
      .map((index) => (wb[index] ?? 0) - (wa[index] ?? 0))
      .find((value) => value !== 0);
    return diff ?? a.key.localeCompare(b.key);
  };
  const place = (done: Action[], rest: Action[]): Action[] => {
    if (rest.length === 0) return done;
    const doneKeys = new Set(done.map((action) => action.key));
    const ready = rest.filter((action) =>
      (action.depends_on ?? []).every((dep) => doneKeys.has(dep) || !keys.has(dep)),
    );
    const next = [...(ready.length > 0 ? ready : rest)].sort(byWeight)[0];
    return place(
      [...done, next],
      rest.filter((action) => action !== next),
    );
  };
  return place([], [...actions]);
};

// The plan: group by group, in each group the actions with most 🔴 first (counting what they
// unblock in other groups), then 🟡, then 🔵; an action always comes after the ones it depends on.
export const orderPlan = (
  actions: readonly Action[],
  pending: Pending,
  groups: readonly string[],
  fallback: string,
): Action[] => {
  const counts = new Map(
    actions.map((action) => [action.key, countsOf(ownFindings(action, pending))]),
  );
  return groups.flatMap((group) =>
    orderGroup(
      actions.filter((action) => groupOf(action, fallback) === group),
      counts,
    ),
  );
};
