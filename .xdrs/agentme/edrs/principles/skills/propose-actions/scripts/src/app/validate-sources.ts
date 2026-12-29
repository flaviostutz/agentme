// Rules of `sources` (agentme-edr-021 rule 09): the links behind the statements of an action. A step of
// the description is cited by its position, so a grounded action can show where each step comes from.
import { isUrl, linkProblem, workspacePathOf, workspacePaths } from './validate-context';
import { citableSteps } from './steps';

const FIELDS = [
  'how_to_test',
  'grounding',
  'root_cause',
  'grouping_reasoning',
  'can_team_do_it',
  'depends_reason',
] as const;
const MAX_LINKS = 5;

type Obj = Record<string, unknown>;

const isObject = (value: unknown): value is Obj =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const hasText = (value: unknown): value is string =>
  typeof value === 'string' && value.trim() !== '';

// The statements of the action that a source can be attached to, as `on` values.
const targetsOf = (action: Obj): Set<string> => {
  const steps = citableSteps(typeof action.description === 'string' ? action.description : '');
  const listed = (name: string): string[] =>
    (Array.isArray(action[name]) ? action[name] : []).map((_, index) => `${name}.${index + 1}`);
  const grounding = isObject(action.grounding) ? action.grounding : {};
  return new Set([
    ...steps.map((_, index) => `description.${index + 1}`),
    ...FIELDS.filter((name) =>
      name === 'grounding' ? hasText(grounding.reasoning) : hasText(action[name]),
    ),
    ...listed('doubts'),
    ...listed('not_available'),
  ]);
};

type Entry = { where: string; on: unknown; links: unknown[] };

const entriesOf = (action: Obj): Entry[] =>
  (Array.isArray(action.sources) ? action.sources : []).map((item, index) => ({
    where: `sources[${index}]`,
    on: isObject(item) ? item.on : undefined,
    links: isObject(item) && Array.isArray(item.links) ? item.links : [],
  }));

// Workspace paths cited by `sources` and by the context map; upsert checks that they exist.
export const citedPaths = (action: Obj): string[] => [
  ...new Set([
    ...workspacePaths(action),
    ...entriesOf(action)
      .flatMap((entry) => entry.links)
      .filter(
        (link): link is string =>
          typeof link === 'string' && linkProblem(link, true) === null && !isUrl(link),
      )
      .map((link) => workspacePathOf(link)),
  ]),
];

export type SourceOptions = {
  // A detailed action must cite a source for each step of its description.
  required: boolean;
  existing?: ReadonlySet<string>;
};

export const sourceIssues = (action: Obj, options: SourceOptions): string[] => {
  if (action.sources !== undefined && !Array.isArray(action.sources))
    return ['sources: must be a list of { on, links }'];
  const targets = targetsOf(action);
  const entries = entriesOf(action);
  const seen = new Set<string>();
  const shape = (action.sources === undefined ? [] : (action.sources as unknown[])).flatMap(
    (item, index) => {
      const where = `sources[${index}]`;
      if (!isObject(item)) return [`${where}: must be an object { on, links }`];
      const { on } = entries[index];
      const duplicate = typeof on === 'string' && seen.has(on);
      if (typeof on === 'string') seen.add(on);
      return [
        ...Object.keys(item)
          .filter((name) => name !== 'on' && name !== 'links')
          .map((name) => `${where}.${name}: unknown attribute`),
        ...(typeof on !== 'string' || !targets.has(on)
          ? [
              `${where}.on: ${String(on)} is not a statement of the action (description.<step>, ${FIELDS.join(', ')}, doubts.<n>, not_available.<n>)`,
            ]
          : []),
        ...(duplicate
          ? [`${where}.on: ${String(on)} appears twice; list all its links in one entry`]
          : []),
        ...(Array.isArray(item.links) && item.links.length > 0 && item.links.length <= MAX_LINKS
          ? []
          : [`${where}.links: 1 to ${MAX_LINKS} links`]),
      ];
    },
  );
  const links = entries.flatMap((entry) =>
    entry.links.flatMap((link, at) => {
      const where = `${entry.where}.links[${at}]`;
      const problem = linkProblem(link, true);
      if (problem !== null) return [`${where}: ${problem}`];
      const path = workspacePathOf(String(link));
      return isUrl(String(link)) || options.existing === undefined || options.existing.has(path)
        ? []
        : [`${where}: ${path} does not exist in the workspace`];
    }),
  );
  const cited = new Set(entries.filter((entry) => entry.links.length > 0).map((entry) => entry.on));
  const uncited = options.required
    ? [...targets]
        .filter((target) => target.startsWith('description.') && !cited.has(target))
        .map((target) => `sources: step ${target.split('.')[1]} of the description cites no source`)
    : [];
  return [...shape, ...links, ...uncited];
};
