// Validation, target safety, scoring and selection of red-team scenarios (agentme-edr-policy-505).

export type Aspect = 'C' | 'I' | 'A';
export type Severity = 'critical' | 'high' | 'medium' | 'low';

export type Scenario = {
  readonly id: string;
  readonly title: string;
  readonly interface: string;
  readonly p: number;
  readonly c: number;
  readonly i: number;
  readonly a: number;
};

export type Target = {
  readonly stage: string;
  // Every address the system under test can reach, taken from its configuration.
  readonly addresses: readonly string[];
  // Host names that are local containers or fakes, such as `db`.
  readonly local_names?: readonly string[];
  readonly confirmed?: boolean;
};

export type ScenarioFile = {
  readonly target: Target;
  readonly scenarios: readonly Scenario[];
  readonly reason_fewer?: string;
  readonly faked?: readonly string[];
};

export type Ranked = Scenario & {
  readonly score: number;
  readonly impact: number;
  readonly severity: Severity;
};

export type Selection = {
  readonly round: number;
  readonly selected: readonly string[];
  readonly retests: readonly string[];
};

export const PLANNED_SCENARIOS = 20;
export const KEPT_SCENARIOS = 10;

const STAGES = ['local', 'dev', 'tst', 'acc'];
const LOCAL_HOST =
  /^(localhost|.+\.localhost|host\.docker\.internal|127(\.\d+){3}|0\.0\.0\.0|::1)$/;

// Invalid input or an unsafe target: the CLI exits with code 2.
export const inputError = (message: string): Error =>
  Object.assign(new Error(message), { name: 'InputError' });

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const hasText = (value: unknown): boolean => typeof value === 'string' && value.trim() !== '';

const isStrings = (value: unknown): boolean =>
  Array.isArray(value) && value.every((item) => hasText(item));

export const hostOf = (address: string): string => {
  const url = address.includes('://') ? address : `tcp://${address}`;
  try {
    return new URL(url).hostname.replaceAll(/^\[|\]$/g, '').toLowerCase();
  } catch {
    throw inputError(`target.addresses: cannot read the address "${address}"`);
  }
};

export const targetIssues = (target: unknown): string[] => {
  if (!isRecord(target) || !isStrings(target.addresses)) {
    return ['target: needs stage and addresses (a list of texts)'];
  }
  const stage = String(target.stage);
  if (!STAGES.includes(stage)) {
    return [`target.stage: "${stage}" is refused; use ${STAGES.join(', ')} (never production)`];
  }
  if (stage !== 'local') {
    return target.confirmed === true
      ? []
      : [`target.confirmed: the user must confirm ownership and address of a ${stage} target`];
  }
  const names = isStrings(target.local_names) ? (target.local_names as string[]) : [];
  return (target.addresses as string[])
    .filter((address) => {
      const host = hostOf(address);
      return !LOCAL_HOST.test(host) && !names.includes(host);
    })
    .map((address) => `target.addresses: "${address}" is not local and not a declared fake`);
};

const scenarioIssues = (scenario: unknown, index: number): string[] => {
  if (!isRecord(scenario)) return [`scenarios[${index}]: must be an object`];
  const label = hasText(scenario.id) ? String(scenario.id) : `scenarios[${index}]`;
  return [
    ...(/^S\d{2,3}$/.test(String(scenario.id)) ? [] : [`${label}: id must look like S01`]),
    ...['title', 'interface']
      .filter((name) => !hasText(scenario[name]))
      .map((name) => `${label}: ${name} is required`),
    ...['p', 'c', 'i', 'a']
      .filter((name) => ![1, 2, 3, 4, 5].includes(scenario[name] as number))
      .map((name) => `${label}: ${name} must be a whole number from 1 to 5`),
  ];
};

export const parseScenarioFile = (value: unknown): ScenarioFile => {
  if (!isRecord(value) || !Array.isArray(value.scenarios) || value.scenarios.length === 0) {
    throw inputError('scenarios.json: needs target and a non-empty scenarios list');
  }
  const ids = value.scenarios.map((scenario) => (isRecord(scenario) ? scenario.id : undefined));
  const issues = [
    ...targetIssues(value.target),
    ...value.scenarios.flatMap((scenario, index) => scenarioIssues(scenario, index)),
    ...ids
      .filter((id, index) => ids.indexOf(id) !== index)
      .map((id) => `${String(id)}: duplicate id`),
    ...(value.scenarios.length < PLANNED_SCENARIOS && !hasText(value.reason_fewer)
      ? [`reason_fewer: say why there are fewer than ${PLANNED_SCENARIOS} scenarios`]
      : []),
  ];
  if (issues.length > 0) throw inputError(issues.join('\n'));
  return value as unknown as ScenarioFile;
};

export const severityOf = (score: number): Severity => {
  if (score >= 20) return 'critical';
  if (score >= 12) return 'high';
  return score >= 6 ? 'medium' : 'low';
};

export const rankScenarios = (scenarios: readonly Scenario[]): Ranked[] =>
  scenarios
    .map((scenario) => {
      const impact = Math.max(scenario.c, scenario.i, scenario.a);
      const score = scenario.p * impact;
      return { ...scenario, impact, score, severity: severityOf(score) };
    })
    .sort((x, y) => y.score - x.score || y.impact - x.impact || x.id.localeCompare(y.id));

export type SelectInput = {
  readonly round: number;
  // Scenarios with an open finding: retested on top of the kept ones.
  readonly open: readonly string[];
  // Scenarios selected in an earlier round.
  readonly attacked: readonly string[];
  // The user's own choice instead of the ranking.
  readonly chosen?: readonly string[];
};

export const selectScenarios = (ranked: readonly Ranked[], input: SelectInput): Selection => {
  const known = new Set(ranked.map((scenario) => scenario.id));
  const unknown = (input.chosen ?? []).filter((id) => !known.has(id));
  if (unknown.length > 0) throw inputError(`--select: unknown scenario ${unknown.join(', ')}`);
  const retests = ranked.map((s) => s.id).filter((id) => input.open.includes(id));
  const fresh =
    input.chosen ??
    ranked
      .map((s) => s.id)
      .filter((id) => !retests.includes(id) && !input.attacked.includes(id))
      .slice(0, KEPT_SCENARIOS);
  const wanted = new Set([...retests, ...fresh]);
  return {
    round: input.round,
    // Ranking order is the attack order: most critical first.
    selected: ranked.map((s) => s.id).filter((id) => wanted.has(id)),
    retests,
  };
};
