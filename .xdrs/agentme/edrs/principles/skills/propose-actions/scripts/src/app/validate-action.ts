import { COMPUTED_ATTRIBUTES, GENERATOR, PLACEHOLDER_PREFIX } from '../shared/constants';
import type { WordCapName } from '../shared/constants';
import { buildStandardFile, validateStandardFile, wordCount } from '../shared/skill-commons';
import type { Action } from '../shared/skill-commons';
import type { CandidateFinding, Config } from '../shared/types';

import { contextIssues } from './validate-context';
import { sourceIssues } from './validate-sources';
import { refId } from './files';

export type ActionContext = {
  config: Config;
  // Pending findings by `producer:key`.
  pending: ReadonlyMap<string, CandidateFinding>;
  // The actions of the plan that are not part of the batch being validated.
  others: readonly Action[];
  // Relative paths cited by the batch that exist in the workspace; without it existence is not checked.
  existing?: ReadonlySet<string>;
};

const KEY_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

export const wordsIn = (value: unknown): number => {
  if (typeof value === 'string') return wordCount(value);
  if (Array.isArray(value)) return value.reduce<number>((sum, item) => sum + wordsIn(item), 0);
  if (typeof value === 'object' && value !== null) return wordsIn(Object.values(value));
  return 0;
};

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const hasText = (value: unknown): boolean => typeof value === 'string' && value.trim() !== '';

const CAPPED: { attribute: string; cap: WordCapName }[] = [
  { attribute: 'description', cap: 'description' },
  { attribute: 'affected_elements', cap: 'affected_elements' },
  { attribute: 'how_to_guides', cap: 'how_to_guides' },
  { attribute: 'executive_summary', cap: 'executive_summary' },
  { attribute: 'details', cap: 'details' },
  { attribute: 'depends_reason', cap: 'depends_reason' },
  { attribute: 'how_to_test', cap: 'how_to_test' },
  { attribute: 'root_cause', cap: 'root_cause' },
  { attribute: 'grouping_reasoning', cap: 'grouping_reasoning' },
  { attribute: 'can_team_do_it', cap: 'can_team_do_it' },
  { attribute: 'complexity_reasoning', cap: 'complexity_reasoning' },
  { attribute: 'doubts', cap: 'doubts' },
  { attribute: 'not_available', cap: 'not_available' },
  { attribute: 'grounding', cap: 'grounding' },
];

const capIssues = (action: Record<string, unknown>, config: Config): string[] =>
  CAPPED.flatMap(({ attribute, cap }) => {
    const words = wordsIn(action[attribute]);
    const limit = config.word_caps[cap];
    return words > limit
      ? [`${attribute}: ${words} words, ${words - limit} over the cap of ${limit}`]
      : [];
  });

const groundingIssues = (action: Record<string, unknown>): string[] => {
  const { grounding } = action;
  if (!isObject(grounding)) return ['grounding: required ({ level, reasoning })'];
  const { level } = grounding;
  if (!['grounded', 'partial', 'needs_research'].includes(String(level))) {
    return ['grounding.level: must be grounded, partial or needs_research'];
  }
  if (level === 'needs_research') {
    return action.kind === 'research'
      ? []
      : ['kind: must be "research" when grounding.level is needs_research'];
  }
  const elements = Array.isArray(action.affected_elements) ? action.affected_elements : [];
  const hasSource =
    (Array.isArray(action.how_to_guides) && action.how_to_guides.length > 0) ||
    (Array.isArray(action.resources) && action.resources.length > 0) ||
    elements.some((element) => isObject(element) && hasText(element.source));
  return hasSource
    ? []
    : [
        `grounding: level ${String(level)} names no source (how_to_guides, resources or an element source); use needs_research`,
      ];
};

const findingIssues = (action: Record<string, unknown>, ctx: ActionContext): string[] => {
  const refs = action.findings;
  if (!Array.isArray(refs)) return ['findings: must be a list of { producer, key }'];
  // An owner action of another group may close no finding itself; build checks that something depends on it.
  if (refs.length === 0) return [];
  const ids = refs.map((ref) =>
    isObject(ref) && hasText(ref.producer) && hasText(ref.key)
      ? refId({ producer: String(ref.producer), key: String(ref.key) })
      : undefined,
  );
  if (ids.includes(undefined)) return ['findings: each item must be { producer, key }'];
  const claimed = new Map(
    ctx.others.flatMap((other) => other.findings.map((ref) => [refId(ref), other.key] as const)),
  );
  const found = ids as string[];
  const types = found.map((id) => ctx.pending.get(id)?.type);
  const sensitive = types.map(
    (type) => type !== undefined && ctx.config.sensitive_types.includes(type),
  );
  return [
    ...found.flatMap((id, index) => [
      ...(ctx.pending.has(id)
        ? []
        : [`findings: ${id} is not a pending finding of the candidates`]),
      ...(found.indexOf(id) === index ? [] : [`findings: ${id} is listed twice`]),
      ...(claimed.has(id)
        ? [`findings: ${id} is already closed by action ${claimed.get(id)}`]
        : []),
    ]),
    ...(sensitive.some(Boolean) && !sensitive.every(Boolean)
      ? ['findings: a finding of a sensitive type must not share an action with other types']
      : []),
  ];
};

const shapeIssues = (action: Record<string, unknown>, label: string): string[] => {
  try {
    const file = buildStandardFile({
      kind: 'actions',
      generator: GENERATOR,
      records: [action as Action],
    });
    const result = validateStandardFile(structuredClone(file), 'analysis', 'actions');
    return result.ok
      ? []
      : result.issues.map((issue) => `${issue.path ?? ''}: ${issue.message}`.replace(/^: /, ''));
  } catch (error) {
    return [
      `${(error as Error).message.replace(/ \(?pass its meaning.*$/, '')} (not in the actions vocabulary of ${label})`,
    ];
  }
};

const dependencyIssues = (action: Record<string, unknown>, key: string): string[] =>
  Array.isArray(action.depends_on) && action.depends_on.includes(key)
    ? ['depends_on: an action cannot depend on itself']
    : [];

const isDetailed = (action: Record<string, unknown>): boolean =>
  isObject(action.grounding) && ['grounded', 'partial'].includes(String(action.grounding.level));

const contextChecks = (action: Record<string, unknown>, ctx: ActionContext): string[] =>
  contextIssues(action, {
    required: isDetailed(action),
    mapCap: ctx.config.word_caps.context_map,
    requestCap: ctx.config.word_caps.team_request,
    existing: ctx.existing,
  });

// Every action written by the agent carries the evaluated complexity and why; only the draft of a
// listed-only action, built by the script, is left unevaluated.
const complexityIssues = (action: Record<string, unknown>): string[] => [
  ...(action.complexity === undefined ? ['complexity: required'] : []),
  ...(hasText(action.complexity_reasoning) ? [] : ['complexity_reasoning: required']),
];

// Errors of one action of the analysis, each as "<key>: <attribute>: <message>". The LLM writes the
// action, so every rule of the standard and the caps are checked here, not left to the model.
export const validateAction = (raw: unknown, index: number, ctx: ActionContext): string[] => {
  if (!isObject(raw)) return [`actions[${index}]: must be an object`];
  const key = hasText(raw.key) ? String(raw.key) : `actions[${index}]`;
  const issues = [
    ...(hasText(raw.key) && KEY_PATTERN.test(key)
      ? []
      : ['key: required, letters, digits, . _ - only']),
    ...(key.toLowerCase().startsWith(PLACEHOLDER_PREFIX)
      ? [`key: the prefix ${PLACEHOLDER_PREFIX} is reserved for generated placeholders`]
      : []),
    ...(hasText(raw.title) ? [] : ['title: required']),
    ...(hasText(raw.description) ? [] : ['description: required (numbered steps)']),
    ...(hasText(raw.executive_summary) ? [] : ['executive_summary: required']),
    ...COMPUTED_ATTRIBUTES.filter((name) => name in raw).map(
      (name) => `${name}: is computed by build from the findings; remove it`,
    ),
    ...groundingIssues(raw),
    ...findingIssues(raw, ctx),
    ...capIssues(raw, ctx.config),
    ...dependencyIssues(raw, key),
    ...contextChecks(raw, ctx),
    ...complexityIssues(raw),
    ...sourceIssues(raw, { required: isDetailed(raw), existing: ctx.existing }),
    ...(typeof raw.effort_days === 'number' &&
    ctx.config.max_effort_days !== null &&
    raw.effort_days > ctx.config.max_effort_days
      ? [
          `effort_days: ${raw.effort_days} is over the configured cap of ${ctx.config.max_effort_days}`,
        ]
      : []),
    ...shapeIssues(raw, key),
  ];
  return issues.map((issue) => `${key}: ${issue}`);
};
