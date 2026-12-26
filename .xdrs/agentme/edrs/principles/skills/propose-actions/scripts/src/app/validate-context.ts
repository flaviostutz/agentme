// Rules of `context_map` and `team_request` (agentme-edr-021 rule 09): every service, step, contact and
// reference carries a source, links are http(s) or relative workspace paths, and nothing is invented.
import { MAX_VERIFIED_AGAINST } from '../shared/constants';

export const NOT_AVAILABLE = 'not_available';
export const ROLES = ['owner', 'contributor', 'consulted', 'informed'];
export const PROCESS_KINDS = ['review', 'intake', 'approval', 'policy'];
export const IMPACTS = ['core', 'supporting'];

const MAP_KEYS = new Set([
  'component',
  'architecture',
  'sources',
  'references',
  'teams',
  'processes',
  'work_split',
  'verified_against',
]);
const REQUEST_KEYS = new Set([
  'team',
  'found',
  'how_to_ask',
  'channel',
  'required_info',
  'sources',
]);

type Obj = Record<string, unknown>;

const isObject = (value: unknown): value is Obj =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const hasText = (value: unknown): value is string =>
  typeof value === 'string' && value.trim() !== '';
const wordsOf = (value: unknown): number =>
  typeof value === 'string' ? value.split(/\s+/u).filter(Boolean).length : 0;
const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
const objects = (value: unknown): Obj[] => list(value).filter(isObject);

export const isUrl = (value: string): boolean => /^https?:\/\/\S+$/iu.test(value.trim());

// The workspace path of a relative link, without its #anchor.
export const workspacePathOf = (value: string): string => value.trim().split('#')[0];

// Null when the link is valid; a URL is only valid where `allowUrl` is true.
export const linkProblem = (value: unknown, allowUrl: boolean): string | null => {
  if (!hasText(value)) return 'must be a link or a workspace path';
  const text = value.trim();
  if (isUrl(text)) return allowUrl ? null : 'must be a workspace path, not a URL';
  if (/^[A-Za-z][A-Za-z0-9+.-]*:/u.test(text)) return 'only http(s) links and workspace paths';
  if (/^([/\\~]|[A-Za-z]:)/u.test(text) || text.includes('\\'))
    return 'must be relative to the workspace, not absolute';
  if (text.split('/').includes('..')) return 'must stay inside the workspace (no ..)';
  return workspacePathOf(text) === '' ? 'must name a file' : null;
};

type LinkRef = { where: string; value: unknown; allowUrl: boolean };

const linksOf = (map: Obj, request: unknown): LinkRef[] => [
  ...list(map.sources).map((value, index) => ({
    where: `context_map.sources[${index}]`,
    value,
    allowUrl: true,
  })),
  ...objects(map.references).map((item, index) => ({
    where: `context_map.references[${index}].url`,
    value: item.url,
    allowUrl: true,
  })),
  ...objects(map.teams).flatMap((team, index) => [
    ...(team.source === undefined
      ? []
      : [
          {
            where: `context_map.teams[${index}].source`,
            value: team.source,
            allowUrl: true,
          },
        ]),
    ...(Array.isArray(team.provides) ? objects(team.provides) : []).map((item, at) => ({
      where: `context_map.teams[${index}].provides[${at}].source`,
      value: item.source,
      allowUrl: true,
    })),
  ]),
  ...(Array.isArray(map.processes) ? objects(map.processes) : []).map((item, index) => ({
    where: `context_map.processes[${index}].source`,
    value: item.source,
    allowUrl: true,
  })),
  ...objects(map.work_split).map((item, index) => ({
    where: `context_map.work_split[${index}].based_on`,
    value: item.based_on,
    allowUrl: true,
  })),
  ...list(map.verified_against).map((value, index) => ({
    where: `context_map.verified_against[${index}]`,
    value,
    allowUrl: false,
  })),
  ...objects(request).flatMap((item, index) =>
    list(item.sources).map((value, at) => ({
      where: `team_request[${index}].sources[${at}]`,
      value,
      allowUrl: true,
    })),
  ),
];

// Valid workspace paths that the action cites; upsert checks that they exist.
export const workspacePaths = (action: Obj): string[] => [
  ...new Set(
    linksOf(isObject(action.context_map) ? action.context_map : {}, action.team_request)
      .filter(
        (link) =>
          typeof link.value === 'string' &&
          linkProblem(link.value, link.allowUrl) === null &&
          !isUrl(link.value),
      )
      .map((link) => workspacePathOf(String(link.value))),
  ),
];

// Text of the map that the word cap counts: links, `verified_against` and fixed values are free.
export const contextTexts = (map: Obj): string[] =>
  [
    map.component,
    map.architecture,
    ...objects(map.references).flatMap((item) => [item.label, item.applies]),
    ...objects(map.teams).flatMap((team) => [
      team.name,
      ...(Array.isArray(team.provides) ? objects(team.provides) : []).map((item) => item.service),
    ]),
    ...(Array.isArray(map.processes) ? objects(map.processes) : []).flatMap((item) => [
      item.team,
      item.step,
      item.before,
    ]),
    ...objects(map.work_split).flatMap((item) => [item.team, item.work]),
  ].filter((text): text is string => typeof text === 'string');

export const contextWords = (map: Obj): number =>
  contextTexts(map).reduce<number>((sum, text) => sum + wordsOf(text), 0);

const textIssues = (item: Obj, names: string[], where: string): string[] =>
  names.filter((name) => !hasText(item[name])).map((name) => `${where}.${name}: required`);

const providesIssues = (provides: unknown, where: string): string[] => {
  if (provides === undefined || provides === NOT_AVAILABLE) return [];
  if (!Array.isArray(provides) || objects(provides).length !== provides.length)
    return [`${where}: a list of { service, source } or ${NOT_AVAILABLE}`];
  return objects(provides).flatMap((item, at) =>
    textIssues(item, ['service', 'source'], `${where}[${at}]`),
  );
};

const teamIssues = (teams: Obj[]): string[] => {
  const seen = new Set<string>();
  return teams.flatMap((team, index) => {
    const where = `context_map.teams[${index}]`;
    const name = hasText(team.name) ? team.name.trim().toLowerCase() : '';
    const duplicate = name !== '' && seen.has(name);
    seen.add(name);
    return [
      ...textIssues(team, ['name'], where),
      ...(duplicate ? [`${where}.name: team listed twice`] : []),
      ...(ROLES.includes(String(team.role)) ? [] : [`${where}.role: one of ${ROLES.join(', ')}`]),
      ...(team.status === undefined || ['known', 'proposed'].includes(String(team.status))
        ? []
        : [`${where}.status: known or proposed`]),
      ...(team.status !== 'proposed' && !hasText(team.source)
        ? [`${where}.source: required for a known team`]
        : []),
      ...providesIssues(team.provides, `${where}.provides`),
    ];
  });
};

const processIssues = (processes: unknown, names: Set<string>): string[] => {
  if (processes === NOT_AVAILABLE) return [];
  if (!Array.isArray(processes))
    return [
      `context_map.processes: required, a list of { team, step, kind, before, source } or ${NOT_AVAILABLE}`,
    ];
  return processes.flatMap((item, index) => {
    const where = `context_map.processes[${index}]`;
    if (!isObject(item)) return [`${where}: must be an object`];
    return [
      ...textIssues(item, ['team', 'step', 'before', 'source'], where),
      ...(hasText(item.team) && !names.has(item.team.trim().toLowerCase())
        ? [`${where}.team: not in context_map.teams`]
        : []),
      ...(PROCESS_KINDS.includes(String(item.kind))
        ? []
        : [`${where}.kind: one of ${PROCESS_KINDS.join(', ')}`]),
    ];
  });
};

const splitIssues = (split: unknown, names: Set<string>, teamCount: number): string[] => {
  if (split === undefined)
    return teamCount >= 2
      ? ['context_map.work_split: required when 2 or more teams are named']
      : [];
  if (!Array.isArray(split)) return ['context_map.work_split: must be a list'];
  return split.flatMap((item, index) => {
    const where = `context_map.work_split[${index}]`;
    if (!isObject(item)) return [`${where}: must be an object`];
    return [
      ...textIssues(item, ['team', 'work', 'based_on'], where),
      ...(hasText(item.team) && !names.has(item.team.trim().toLowerCase())
        ? [`${where}.team: not in context_map.teams`]
        : []),
      ...(IMPACTS.includes(String(item.impact))
        ? []
        : [`${where}.impact: one of ${IMPACTS.join(', ')}`]),
    ];
  });
};

const mapIssues = (map: Obj): string[] => {
  const teams = list(map.teams);
  const names = new Set(
    objects(teams)
      .filter((team) => hasText(team.name))
      .map((team) => String(team.name).trim().toLowerCase()),
  );
  const verified = list(map.verified_against);
  return [
    ...Object.keys(map)
      .filter((name) => !MAP_KEYS.has(name))
      .map((name) => `context_map.${name}: unknown attribute`),
    ...textIssues(map, ['component', 'architecture'], 'context_map'),
    ...(map.sources === undefined || Array.isArray(map.sources)
      ? []
      : ['context_map.sources: must be a list of links']),
    ...(Array.isArray(map.references) && objects(map.references).length === map.references.length
      ? objects(map.references).flatMap((item, index) =>
          textIssues(item, ['kind', 'label', 'url', 'applies'], `context_map.references[${index}]`),
        )
      : ['context_map.references: required, a list (may be empty)']),
    ...(teams.length === 0 || objects(teams).length !== teams.length
      ? ['context_map.teams: required, a list of teams']
      : teamIssues(objects(teams))),
    ...processIssues(map.processes, names),
    ...splitIssues(map.work_split, names, teams.length),
    ...(Array.isArray(map.verified_against) &&
    verified.length > 0 &&
    verified.length <= MAX_VERIFIED_AGAINST
      ? []
      : [`context_map.verified_against: required, 1 to ${MAX_VERIFIED_AGAINST} workspace paths`]),
  ];
};

const requestIssues = (
  request: unknown,
  action: Obj,
  names: Set<string> | null,
  cap: number,
): string[] => {
  if (request === undefined) return [];
  if (action.kind !== 'monitor') return ['team_request: only on a monitor action'];
  if (!Array.isArray(request)) return ['team_request: must be a list'];
  const seen = new Set<string>();
  return request.flatMap((item, index) => {
    const where = `team_request[${index}]`;
    if (!isObject(item)) return [`${where}: must be an object`];
    const team = hasText(item.team) ? item.team.trim().toLowerCase() : '';
    const duplicate = team !== '' && seen.has(team);
    seen.add(team);
    const words = ['how_to_ask', 'channel', 'required_info'].reduce(
      (sum, name) => sum + wordsOf(item[name]),
      0,
    );
    return [
      ...Object.keys(item)
        .filter((name) => !REQUEST_KEYS.has(name))
        .map((name) => `${where}.${name}: unknown attribute`),
      ...textIssues(item, ['team'], where),
      ...(duplicate ? [`${where}.team: more than one request for the team`] : []),
      ...(team !== '' && names !== null && !names.has(team)
        ? [`${where}.team: not in context_map.teams`]
        : []),
      ...(words > cap ? [`${where}: ${words} words, ${words - cap} over the cap of ${cap}`] : []),
      ...(typeof item.found === 'boolean' ? [] : [`${where}.found: true or false`]),
      ...(item.found === true
        ? [
            ...textIssues(item, ['how_to_ask'], where),
            ...(list(item.sources).length === 0
              ? [`${where}.sources: required, the link of the instructions`]
              : []),
          ]
        : []),
      ...(item.found === false
        ? ['how_to_ask', 'channel', 'required_info']
            .filter((name) => item[name] !== undefined)
            .map(
              (name) =>
                `${where}.${name}: must be absent when found is false (never invent a contact)`,
            )
        : []),
    ];
  });
};

export type ContextOptions = {
  // A detailed action must carry the map.
  required: boolean;
  mapCap: number;
  requestCap: number;
  // Relative paths that exist in the workspace; without it the existence is not checked.
  existing?: ReadonlySet<string>;
};

export const contextIssues = (action: Obj, options: ContextOptions): string[] => {
  const map = action.context_map;
  if (map === undefined && action.team_request === undefined)
    return options.required ? ['context_map: required for a detailed action'] : [];
  if (map !== undefined && !isObject(map)) return ['context_map: must be an object'];
  const names = isObject(map)
    ? new Set(
        objects(map.teams)
          .filter((team) => hasText(team.name))
          .map((team) => String(team.name).trim().toLowerCase()),
      )
    : null;
  const links = linksOf(isObject(map) ? map : {}, action.team_request);
  const words = isObject(map) ? contextWords(map) : 0;
  return [
    ...(map === undefined && options.required
      ? ['context_map: required for a detailed action']
      : []),
    ...(isObject(map) ? mapIssues(map) : []),
    ...(words > options.mapCap
      ? [`context_map: ${words} words, ${words - options.mapCap} over the cap of ${options.mapCap}`]
      : []),
    ...requestIssues(action.team_request, action, names, options.requestCap),
    ...links.flatMap((link) => {
      if (link.value === undefined) return [];
      const problem = linkProblem(link.value, link.allowUrl);
      if (problem !== null) return [`${link.where}: ${problem}`];
      const path = workspacePathOf(String(link.value));
      return isUrl(String(link.value)) ||
        options.existing === undefined ||
        options.existing.has(path)
        ? []
        : [`${link.where}: ${path} does not exist in the workspace`];
    }),
  ];
};
