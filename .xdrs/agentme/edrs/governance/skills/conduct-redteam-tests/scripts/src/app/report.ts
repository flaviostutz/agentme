// Turns ranked scenarios and attack results into the state of a run (agentme-edr-policy-505).
import { inputError, type Aspect, type Ranked, type Severity, type Selection } from './scenarios';

export type Outcome = 'held' | 'broke' | 'blocked' | 'suspected';

export type Result = {
  readonly outcome: Outcome;
  readonly broken?: readonly Aspect[];
  readonly where?: string;
  readonly what?: string;
  readonly fix?: string;
  readonly confirm?: string;
  readonly evidence?: string;
};

export type Status = Outcome | 'fixed' | 'backlog';

export type Finding = {
  readonly severity: Severity;
  readonly reproduced: boolean;
  readonly broken: readonly Aspect[];
  readonly where: string;
  readonly what: string;
  readonly fix: string;
  readonly confirm?: string;
  readonly evidence?: string;
};

export type Entry = Ranked & {
  readonly status: Status;
  // Present once the scenario found something, also after it was fixed.
  readonly finding?: Finding;
  readonly open: boolean;
};

export type Report = {
  readonly round: number;
  readonly selected: readonly string[];
  // Every scenario selected in any round.
  readonly attacked: readonly string[];
  readonly entries: readonly Entry[];
  readonly warnings: readonly string[];
};

const ASPECTS: readonly Aspect[] = ['C', 'I', 'A'];
export const SEVERITIES: readonly Severity[] = ['critical', 'high', 'medium', 'low'];

const hasText = (value: unknown): boolean => typeof value === 'string' && value.trim() !== '';

// A result that is missing a required value is not trusted: the scenario counts as blocked.
export const parseResult = (value: unknown): Result | undefined => {
  if (typeof value !== 'object' || value === null) return undefined;
  const result = value as Result;
  if (result.outcome === 'held' || result.outcome === 'blocked') return result;
  if (result.outcome !== 'broke' && result.outcome !== 'suspected') return undefined;
  const complete =
    Array.isArray(result.broken) &&
    result.broken.length > 0 &&
    result.broken.every((aspect) => ASPECTS.includes(aspect)) &&
    [result.what, result.fix, result.where].every((text) => hasText(text)) &&
    (result.outcome === 'broke' || hasText(result.confirm));
  return complete ? result : undefined;
};

const findingOf = (entry: Ranked, result: Result): Finding => {
  const reproduced = result.outcome === 'broke';
  const capped =
    !reproduced && SEVERITIES.indexOf(entry.severity) < SEVERITIES.indexOf('medium')
      ? 'medium'
      : entry.severity;
  return {
    severity: capped,
    reproduced,
    broken: ASPECTS.filter((aspect) => result.broken?.includes(aspect)),
    where: String(result.where),
    what: String(result.what),
    fix: String(result.fix),
    ...(result.confirm === undefined ? {} : { confirm: result.confirm }),
    ...(result.evidence === undefined ? {} : { evidence: result.evidence }),
  };
};

const entryOf = (scenario: Ranked, result: Result | undefined, before?: Entry): Entry => {
  const found = before?.finding;
  if (result?.outcome === 'broke' || result?.outcome === 'suspected') {
    return {
      ...scenario,
      status: result.outcome,
      finding: findingOf(scenario, result),
      open: true,
    };
  }
  if (found === undefined) {
    return { ...scenario, status: result?.outcome ?? 'backlog', open: false };
  }
  if (result?.outcome === 'held') {
    return { ...scenario, status: 'fixed', finding: found, open: false };
  }
  // Blocked or not run again: what was known stays.
  const status = before?.status ?? 'blocked';
  return { ...scenario, status, finding: found, open: before?.open ?? true };
};

export type BuildInput = {
  readonly ranked: readonly Ranked[];
  readonly selection: Selection;
  // Parsed content of results/<id>.json; a missing id has no result file.
  readonly results: ReadonlyMap<string, unknown>;
  readonly previous?: Report;
  readonly faked?: readonly string[];
};

export const buildReport = (input: BuildInput): Report => {
  const { ranked, selection, results, previous } = input;
  const before = new Map(previous?.entries.map((entry) => [entry.id, entry]));
  const lost = [...before.values()].filter(
    (entry) => entry.finding !== undefined && !ranked.some((scenario) => scenario.id === entry.id),
  );
  if (lost.length > 0) {
    throw inputError(
      `scenarios.json: ${lost.map((entry) => entry.id).join(', ')} has a finding; never remove or renumber it`,
    );
  }
  const entries = ranked.map((scenario) => {
    const parsed = parseResult(results.get(scenario.id));
    const missed =
      parsed === undefined &&
      (selection.selected.includes(scenario.id) || results.has(scenario.id));
    return entryOf(scenario, missed ? { outcome: 'blocked' } : parsed, before.get(scenario.id));
  });
  const invalid = ranked
    .map((s) => s.id)
    .filter((id) => results.has(id) && parseResult(results.get(id)) === undefined);
  return {
    round: selection.round,
    selected: selection.selected,
    attacked: [...new Set([...(previous?.attacked ?? []), ...selection.selected])],
    entries,
    warnings: [
      ...(input.faked ?? []).map((name) => `Faked dependency: ${name}`),
      ...invalid.map((id) => `${id}: incomplete or unreadable result, counted as blocked`),
    ],
  };
};

export const roundCounts = (report: Report): string => {
  const attacked = report.entries.filter((entry) => report.selected.includes(entry.id));
  const count = (...statuses: Status[]): number =>
    attacked.filter((entry) => statuses.includes(entry.status)).length;
  return (
    `Red-team round ${report.round}: ${attacked.length} attacked | ${count('broke')} broke, ` +
    `${count('suspected')} suspected, ${count('blocked')} blocked, ${count('held', 'fixed')} held`
  );
};

export const verdictOf = (entries: readonly Entry[], aspect: Aspect): string => {
  const open = entries.flatMap((entry) =>
    entry.open && entry.finding?.broken.includes(aspect) ? [entry.finding] : [],
  );
  const reproduced = open.filter((finding) => finding.reproduced);
  const worst = SEVERITIES.find((severity) => reproduced.some((f) => f.severity === severity));
  if (worst !== undefined) {
    return `BROKEN (${reproduced.filter((f) => f.severity === worst).length} ${worst})`;
  }
  if (open.length > 0) return 'suspected';
  const key = aspect.toLowerCase() as 'c' | 'i' | 'a';
  // An impact of 1 means the scenario does not exercise the aspect.
  const tested = entries.some(
    (entry) => entry[key] > 1 && (entry.status === 'held' || entry.status === 'fixed'),
  );
  return tested ? 'held' : 'not tested';
};

export const verdictLine = (report: Report): string =>
  ASPECTS.map((aspect) => `${aspect}: ${verdictOf(report.entries, aspect)}`).join('   ');

// Open findings first, most severe first; the position plus one is the number shown everywhere.
export const findingsOf = (report: Report): Entry[] =>
  report.entries
    .filter((entry) => entry.finding !== undefined)
    .sort(
      (x, y) =>
        Number(y.open) - Number(x.open) ||
        SEVERITIES.indexOf(x.finding!.severity) - SEVERITIES.indexOf(y.finding!.severity) ||
        x.id.localeCompare(y.id),
    );
