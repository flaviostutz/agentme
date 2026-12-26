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
  const needed = new Set(actions.flatMap((action) => action.depends_on ?? []));
  const orphans = actions
    .filter((action) => action.findings.length === 0 && !needed.has(action.key))
    .map((action) => `${action.key}: closes no finding and no action depends on it`);
  return [
    ...missing,
    ...orphans,
    ...(cycle ? [`depends_on forms a cycle: ${cycle.join(' -> ')}`] : []),
  ];
};

// Invented teams (rule 09 of agentme-edr-021): one status per team, a proposed team is not a group of
// the findings, and a monitor depends on each proposed fix.
export const teamErrors = (
  actions: readonly Action[],
  pending: ReadonlyMap<string, CandidateFinding>,
): string[] => {
  const findingGroups = new Set(
    [...pending.values()].flatMap((finding) =>
      finding.support_group ? [finding.support_group] : [],
    ),
  );
  const statuses = new Map<string, Set<string>>();
  for (const action of actions) {
    if (action.support_group === undefined) continue;
    const seen = statuses.get(action.support_group) ?? new Set<string>();
    seen.add(action.team_status ?? 'known');
    statuses.set(action.support_group, seen);
  }
  const monitored = new Set(
    actions
      .filter((action) => action.kind === 'monitor')
      .flatMap((action) => action.depends_on ?? []),
  );
  const researches = new Set(
    actions.filter((action) => action.kind === 'research').map((action) => action.key),
  );
  return [
    ...[...statuses.entries()]
      .filter(([, seen]) => seen.size > 1)
      .map(([group]) => `${group}: is both known and proposed in the plan`),
    ...actions
      .filter(
        (action) =>
          action.team_status === 'proposed' &&
          action.support_group !== undefined &&
          findingGroups.has(action.support_group),
      )
      .map(
        (action) =>
          `${action.key}: team ${action.support_group ?? ''} is proposed but it is the support group of findings, so it is known`,
      ),
    ...actions
      .filter((action) => action.team_status === 'proposed' && !monitored.has(action.key))
      .map(
        (action) =>
          `${action.key}: team ${action.support_group ?? '(none)'} is proposed but no monitor action depends on it`,
      ),
    ...actions
      .filter(
        (action) =>
          action.team_status === 'proposed' &&
          !(action.depends_on ?? []).some((key) => researches.has(key)),
      )
      .map(
        (action) =>
          `${action.key}: team ${action.support_group ?? '(none)'} is proposed, so the action must depend on a research action that finds its real owner and the first contact`,
      ),
  ];
};

const sorted = (values: Iterable<string>): string[] => [...new Set(values)].sort();

const same = (a: string | undefined, b: string | undefined): boolean =>
  a !== undefined && b !== undefined && a.trim().toLowerCase() === b.trim().toLowerCase();

// Asking other teams (rule 09 of agentme-edr-021): a monitor with a context map has a team_request for
// the team of each fix it depends on, and a review, intake or approval step of another team is an
// action of that team that the fix depends on.
export const requestErrors = (actions: readonly Action[]): string[] => {
  const byKey = new Map(actions.map((action) => [action.key, action]));
  const monitors = actions
    .filter((action) => action.kind === 'monitor' && action.context_map !== undefined)
    .flatMap((monitor) =>
      (monitor.depends_on ?? [])
        .map((key) => byKey.get(key))
        .filter((fix): fix is Action => fix?.kind === 'fix' && fix.support_group !== undefined)
        .filter((fix) => !same(fix.support_group, monitor.support_group))
        .filter(
          (fix) => !(monitor.team_request ?? []).some((item) => same(item.team, fix.support_group)),
        )
        .map(
          (fix) =>
            `${monitor.key}: no team_request for team ${fix.support_group ?? ''} (fix ${fix.key})`,
        ),
    );
  const gates = actions
    .filter((action) => action.kind !== 'monitor' && action.kind !== 'research')
    .flatMap((action) =>
      (Array.isArray(action.context_map?.processes) ? action.context_map.processes : [])
        .filter((step) => step.kind !== 'policy' && !same(step.team, action.support_group))
        .filter(
          (step) =>
            !(action.depends_on ?? []).some((key) =>
              same(byKey.get(key)?.support_group, step.team),
            ),
        )
        .map(
          (step) =>
            `${action.key}: the ${step.kind} step of team ${step.team} needs an action of that team that this action depends on`,
        ),
    );
  return [...monitors, ...gates];
};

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
  const dated = members
    .filter((member) => member.target_date)
    .sort((a, b) => (a.target_date ?? '').localeCompare(b.target_date ?? ''));
  const dates = dated.map((member) => (member.target_date ?? '').slice(0, 10));
  const nearest = dated[0];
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
    // An owner action without findings takes its urgency from the actions that depend on it.
    ...(members.length === 0 ? {} : { severity, urgency }),
    ...(dates.length === 0
      ? {}
      : {
          target: {
            date: dates[0],
            days: daysBetween(today, dates[0]),
            source:
              nearest?.target_source ?? `earliest target_date of ${members.length} finding(s)`,
            ...(nearest?.target_link === undefined ? {} : { policy_link: nearest.target_link }),
          },
        }),
    ...(sensitive ? { sensitive: true } : {}),
    ...(assumed.length === 0 ? {} : { assumed }),
  };
};

const DAY_MS = 86_400_000;
const NUMBERS_SHOWN = 4;
const SUMMARY_TEXT_WORDS = 20;
const TITLE_TEXT_CHARS = 60;

const timeOf = (member: CandidateFinding): number =>
  member.target_date === undefined ? Number.POSITIVE_INFINITY : Date.parse(member.target_date);

// One placeholder never mixes urgencies, nor target dates further apart than `spreadDays`.
export const placeholderParts = (
  members: readonly CandidateFinding[],
  spreadDays: number,
): CandidateFinding[][] =>
  (['now', 'then', 'later'] as const).flatMap((urgency) => {
    const own = members
      .filter((member) => member.urgency === urgency)
      .sort((a, b) => timeOf(a) - timeOf(b));
    const parts: { start: number; items: CandidateFinding[] }[] = [];
    for (const member of own) {
      const time = timeOf(member);
      const last = parts.at(-1);
      if (
        last !== undefined &&
        (!Number.isFinite(time) || time - last.start <= spreadDays * DAY_MS)
      )
        last.items.push(member);
      else parts.push({ start: time, items: [member] });
    }
    return parts.map((part) => part.items);
  });

const labelOf = (member: CandidateFinding): string => String(member.number ?? member.key);

const numbersText = (members: readonly CandidateFinding[]): string => {
  const shown = members.slice(0, NUMBERS_SHOWN).map((member) => labelOf(member));
  const more = members.length - shown.length;
  return `${shown.join(', ')}${more > 0 ? ` and ${more} more` : ''}`;
};

const plain = (text: string, words: number): string =>
  text
    .replaceAll(/[\r\n|`<>[\]]+/g, ' ')
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, words)
    .join(' ');

// The complexity of a listed-only action is a draft from the severity and the number of findings.
const DRAFT_COMPLEXITY: Readonly<Record<string, NonNullable<Action['complexity']>>> = {
  critical: 'high',
  high: 'high',
  medium: 'medium',
  low: 'low',
  info: 'low',
};

// The draft goes one level up for many findings.
const MANY_FINDINGS = 5;
export const draftComplexity = (
  members: readonly CandidateFinding[],
): NonNullable<Action['complexity']> => {
  const base =
    DRAFT_COMPLEXITY[highestSeverity(members.map((member) => member.severity))] ?? 'medium';
  if (members.length <= MANY_FINDINGS) return base;
  return base === 'low' ? 'medium' : 'high';
};

// A placeholder is a short `needs_research` action built from the findings only: it is listed,
// not investigated, and `refine` details it later. A sensitive type shows no text of its record.
export const placeholderFor = (
  clusterId: string,
  label: string,
  members: readonly CandidateFinding[],
  sensitiveTypes: readonly string[] = [],
  part?: number,
): Action => {
  const [first] = members;
  const sensitive = first?.type !== undefined && sensitiveTypes.includes(first.type);
  const text = sensitive || first?.description === undefined ? '' : plain(first.description, 60);
  const plainTitle = (text === '' ? label : text).slice(0, TITLE_TEXT_CHARS);
  const title = sensitive ? `${first?.type} ${labelOf(first)}` : plainTitle;
  const count = members.length === 1 ? '1 finding' : `${members.length} findings`;
  return {
    key: `${PLACEHOLDER_PREFIX}${clusterId}${part === undefined ? '' : `-p${part}`}`,
    title,
    kind: 'research',
    findings: members.map((member) => ({
      producer: member.producer,
      key: member.key,
    })),
    details: `NOT REFINED YET: misses information and in-depth analysis. Refine it to get the fix and the risk.`,
    executive_summary: `${count} (${numbersText(members)})${text === '' ? '' : `: ${plain(text, SUMMARY_TEXT_WORDS)}`}.`,
    description:
      '1. Detail this action (refine) so that its findings, records and scopes are investigated.',
    grounding: {
      level: 'needs_research',
      reasoning: `Listed only: the analysis did not detail this group (${NOT_DETAILED}).`,
    },
    effort_days: 1,
    effort_confidence: 'low',
    effort_assumptions: `Not estimated: ${NOT_DETAILED}.`,
    complexity: draftComplexity(members),
    complexity_confidence: 'low',
    complexity_reasoning: `Draft from the highest severity and the number of findings; not evaluated: ${NOT_DETAILED}.`,
    doubts: [NOT_DETAILED],
  };
};

// A previous run may have given the placeholder another key, so the marker is the doubt.
export const isPlaceholder = (action: Action): boolean =>
  (action.doubts ?? []).includes(NOT_DETAILED);
