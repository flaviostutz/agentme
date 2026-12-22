import { NOT_DETAILED, PLACEHOLDER_PREFIX } from '../shared/constants';
import { usageError } from '../shared/errors';
import type { Action } from '../shared/skill-commons';
import type { CandidateFinding, Config } from '../shared/types';

import { daysBetween } from './dates';
import { refId } from './files';
import { highestSeverity, mostUrgent } from './standard-rules';

export type Coverage = {
  uncovered: string[];
  multiple: { id: string; actions: string[] }[];
  unknown: { id: string; action: string }[];
};

// Every pending finding must be closed by exactly one action (rule 08 of agentme-edr-021).
export const coverageOf = (
  pending: ReadonlyMap<string, CandidateFinding>,
  actions: readonly Action[],
): Coverage => {
  const owners = new Map<string, string[]>();
  const unknown: Coverage['unknown'] = [];
  for (const action of actions) {
    for (const ref of action.findings) {
      const id = refId(ref);
      if (pending.has(id)) owners.set(id, [...(owners.get(id) ?? []), action.key]);
      else unknown.push({ id, action: action.key });
    }
  }
  return {
    uncovered: [...pending.keys()].filter((id) => !owners.has(id)),
    multiple: [...owners.entries()]
      .filter(([, keys]) => keys.length > 1)
      .map(([id, keys]) => ({ id, actions: keys })),
    unknown,
  };
};

export const coverageErrors = (coverage: Coverage): string[] => [
  ...coverage.uncovered.map((id) => `${id}: pending finding not covered by any action`),
  ...coverage.multiple.map(
    ({ id, actions }) => `${id}: closed by ${actions.length} actions (${actions.join(', ')})`,
  ),
  ...coverage.unknown.map(
    ({ id, action }) => `${action}: refers to ${id}, which is not a pending finding`,
  ),
];

export const dependencyErrors = (actions: readonly Action[]): string[] => {
  const keys = new Set(actions.map((action) => action.key));
  const missing = actions.flatMap((action) =>
    (action.depends_on ?? [])
      .filter((key) => !keys.has(key))
      .map((key) => `${action.key}: depends_on ${key}, which is not an action of the plan`),
  );
  const graph = new Map(actions.map((action) => [action.key, action.depends_on ?? []]));
  const cyclic = (key: string, path: readonly string[]): string[] | null => {
    if (path.includes(key)) return [...path.slice(path.indexOf(key)), key];
    for (const next of graph.get(key) ?? []) {
      const found = cyclic(next, [...path, key]);
      if (found !== null) return found;
    }
    return null;
  };
  const cycle = actions.map((action) => cyclic(action.key, [])).find((found) => found !== null);
  return [...missing, ...(cycle ? [`depends_on forms a cycle: ${cycle.join(' -> ')}`] : [])];
};

const sorted = (values: Iterable<string>): string[] => [...new Set(values)].sort();

// The attributes that `build` computes from the findings of an action.
export const enrich = (
  action: Action,
  pending: ReadonlyMap<string, CandidateFinding>,
  config: Config,
  today: string,
): Action => {
  const members = action.findings.map((ref) => {
    const found = pending.get(refId(ref));
    if (found === undefined)
      throw usageError(`${action.key}: ${refId(ref)} is not a pending finding`);
    return found;
  });
  const urgency = mostUrgent(members.map((member) => member.urgency));
  const severity = highestSeverity(members.map((member) => member.severity));
  const dates = sorted(
    members.flatMap((member) => (member.target_date ? [member.target_date.slice(0, 10)] : [])),
  );
  const groups = sorted(
    members.flatMap((member) => (member.support_group ? [member.support_group] : [])),
  );
  const assumed = sorted(members.flatMap((member) => member.assumed ?? []));
  const sensitive = members.some(
    (member) => member.type !== undefined && config.sensitive_types.includes(member.type),
  );
  return {
    ...action,
    ...(action.support_group === undefined && groups.length === 1
      ? { support_group: groups[0] }
      : {}),
    severity,
    urgency,
    ...(dates.length === 0
      ? {}
      : {
          target: {
            date: dates[0],
            days: daysBetween(today, dates[0]),
            source: `earliest target_date of ${members.length} finding(s)`,
          },
        }),
    ...(sensitive ? { sensitive: true } : {}),
    ...(assumed.length === 0 ? {} : { assumed }),
  };
};

// A pending finding that no detailed action covers becomes a listed-only action, so that it is
// neither lost nor silently invented; `refine` details it later.
export const placeholderFor = (
  clusterId: string,
  label: string,
  members: readonly CandidateFinding[],
): Action => ({
  key: `${PLACEHOLDER_PREFIX}${clusterId}`,
  title: `${label}: ${members.length} finding(s), not detailed`,
  kind: 'research',
  findings: members.map((member) => ({ producer: member.producer, key: member.key })),
  grounding: {
    level: 'needs_research',
    reasoning: 'Listed only: the analysis did not detail this group.',
  },
  doubts: [NOT_DETAILED],
});

// A previous run may have given the placeholder another key, so the marker is the doubt.
export const isPlaceholder = (action: Action): boolean =>
  (action.doubts ?? []).includes(NOT_DETAILED);
