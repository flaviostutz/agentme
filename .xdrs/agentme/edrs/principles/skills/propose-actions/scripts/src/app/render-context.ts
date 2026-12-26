// The "Context map" and "Request to team" sections of actions.md, and the blockers shown next to an
// action. All text comes from the analysis, so it is escaped and never read as Markdown or instructions.
import { NOT_FOUND_CONTACT } from '../shared/constants';
import { escapeMarkdown } from '../shared/skill-commons';
import type { Action, ContextMap, TeamRequest } from '../shared/skill-commons';

import {
  anchorOf,
  cell,
  headingOf,
  hrefOf,
  mdLink,
  rich,
  sourceLink,
  table,
  withSources,
} from './render-common';
import type { PlanContext } from './render-common';
import { isUrl } from './validate-context';

const GRAPH_ROWS = 6;
const LABEL_CHARS = 40;
const CHAT_WORDS = 10;
const REPORT_WORDS = 15;
const BLOCKERS_SHOWN = 4;

const NOT_AVAILABLE = 'not_available';

const linkOf = sourceLink;

const sourcesOf = (values: readonly string[], ctx: PlanContext): string =>
  values.length === 0 ? '-' : values.map((value) => linkOf(value, ctx)).join(', ');

const trimWords = (text: string, words: number): string =>
  text.split(/\s+/u).filter(Boolean).slice(0, words).join(' ');

// One line of plain text for the ASCII graph (inside a code block nothing is interpreted).
const labelOf = (value: unknown): string => {
  const text = String(value ?? '')
    .replaceAll(/[\s`]+/gu, ' ')
    .trim();
  return text.length > LABEL_CHARS ? `${text.slice(0, LABEL_CHARS - 3)}...` : text;
};

const providesOf = (team: ContextMap['teams'][number]): string[] =>
  Array.isArray(team.provides) ? team.provides.map((item) => item.service) : [];

const graphLines = (action: Action, map: ContextMap): string[] => {
  const refs = map.references.slice(0, GRAPH_ROWS).map((item) => labelOf(item.label));
  const hiddenRefs = map.references.length - refs.length;
  const teams = map.teams.slice(0, GRAPH_ROWS);
  const hiddenTeams = map.teams.length - teams.length;
  const split = new Map(
    (map.work_split ?? []).map((item) => [item.team.trim().toLowerCase(), item] as const),
  );
  const teamLine = (team: ContextMap['teams'][number], last: boolean): string[] => {
    const item = split.get(team.name.trim().toLowerCase());
    const services = providesOf(team)
      .slice(0, 2)
      .map((item) => labelOf(item))
      .join('; ');
    const detail = [
      item === undefined ? '' : `${item.impact}: ${labelOf(item.work)}`,
      services === '' ? '' : `provides ${services}`,
    ]
      .filter(Boolean)
      .join(' | ');
    return [
      `        ${last ? '`' : '|'}-- ${labelOf(team.name)} (${team.role})${detail === '' ? '' : ` -> ${detail}`}`,
    ];
  };
  return [
    '```text',
    `Finding: ${labelOf(action.title)}`,
    `\`-- Component: ${labelOf(map.component)}`,
    `    |-- References: ${refs.join('; ') || 'none'}${hiddenRefs > 0 ? `; +${hiddenRefs} more` : ''}`,
    '    `-- Teams',
    ...teams.flatMap((team, index) =>
      teamLine(team, index === teams.length - 1 && hiddenTeams === 0),
    ),
    ...(hiddenTeams > 0 ? [`        \`-- +${hiddenTeams} more`] : []),
    '```',
  ];
};

const processLines = (map: ContextMap, ctx: PlanContext): string[] => {
  if (map.processes === NOT_AVAILABLE || map.processes.length === 0) return [];
  return [
    '',
    '**Process steps**',
    '',
    ...table(
      ['Team', 'Kind', 'Step', 'Before', 'Source'],
      map.processes.map((item) => [
        rich(item.team),
        cell(item.kind),
        rich(item.step),
        rich(item.before),
        linkOf(item.source, ctx),
      ]),
    ),
  ];
};

const providesCell = (team: ContextMap['teams'][number], ctx: PlanContext): string => {
  if (team.provides === NOT_AVAILABLE) return '_not available_';
  if (!Array.isArray(team.provides) || team.provides.length === 0) return '-';
  return team.provides
    .map((item) => `${rich(item.service)} (${linkOf(item.source, ctx)})`)
    .join('<br>');
};

// The Provides column only appears when some team has documented services.
const teamsTable = (teams: ContextMap['teams'], ctx: PlanContext): string[] => {
  const withServices = teams.some(
    (team) => Array.isArray(team.provides) && team.provides.length > 0,
  );
  return table(
    ['Team', 'Role', ...(withServices ? ['Provides'] : []), 'Source'],
    teams.map((team) => [
      `${rich(team.name)}${team.status === 'proposed' ? ' (proposed)' : ''}`,
      cell(team.role),
      ...(withServices ? [providesCell(team, ctx)] : []),
      team.source === undefined ? '-' : linkOf(team.source, ctx),
    ]),
  );
};

export const contextSection = (action: Action, ctx: PlanContext): string[] => {
  const map = action.context_map;
  if (map === undefined) return [];
  const { teams } = map;
  return [
    '#### Context map',
    '',
    `**Component:** ${rich(map.component)}`,
    '',
    `**Architecture:** ${withSources(rich(map.architecture), map.sources ?? [], ctx)}`,
    '',
    ...graphLines(action, map),
    '',
    '**References**',
    '',
    ...(map.references.length === 0
      ? ['- none documented']
      : table(
          ['Kind', 'Reference', 'Applies'],
          map.references.map((item) => [
            cell(item.kind),
            mdLink(escapeMarkdown(item.label), hrefOf(item.url, ctx)),
            rich(item.applies),
          ]),
        )),
    '',
    '**Teams**',
    '',
    ...teamsTable(teams, ctx),
    ...processLines(map, ctx),
    ...((map.work_split ?? []).length === 0
      ? []
      : [
          '',
          '**Work split**',
          '',
          ...table(
            ['Team', 'Work', 'Impact', 'Based on'],
            (map.work_split ?? []).map((item) => [
              rich(item.team),
              rich(item.work),
              cell(item.impact),
              linkOf(item.based_on, ctx),
            ]),
          ),
        ]),
    '',
    `**Verified against:** ${map.verified_against.map((path) => linkOf(path, ctx)).join(', ')}`,
  ];
};

const requestLine = (item: TeamRequest, ctx: PlanContext): string =>
  item.found
    ? `- **${rich(item.team)}:** ${rich(item.how_to_ask)}${item.channel === undefined ? '' : ` Channel: ${rich(item.channel)}.`}${item.required_info === undefined ? '' : ` Needs: ${rich(item.required_info)}.`} Sources: ${sourcesOf(item.sources, ctx)}`
    : `- **${rich(item.team)}:** ${NOT_FOUND_CONTACT}`;

export const requestSection = (action: Action, ctx: PlanContext): string[] =>
  (action.team_request ?? []).length === 0
    ? []
    : [
        '#### Request to team',
        '',
        ...(action.team_request ?? []).map((item) => requestLine(item, ctx)),
      ];

type BlockerKind =
  | 'no_contact'
  | 'process_gate'
  | 'undocumented_services'
  | 'unverified_sources'
  | 'missing_context';

export type Blocker = { kind: BlockerKind; text: string; sources: string[] };

const short = (text: string): string => trimWords(text.replaceAll(/[\r\n|`<>[\]]+/gu, ' '), 4);

// The things that may stop an action from being done, from the most to the least relevant; the
// sources are the documents that tell about the team or the step that blocks.
export const blockersOf = (action: Action): Blocker[] => {
  const map = action.context_map;
  const requests = action.team_request ?? [];
  const sourceOfTeam = (name: string): string[] => {
    const source = (map?.teams ?? []).find(
      (team) => team.name.trim().toLowerCase() === name.trim().toLowerCase(),
    )?.source;
    return source === undefined ? [] : [source];
  };
  const unchecked = requests.find(
    (item) =>
      item.found && item.sources.length > 0 && item.sources.every((source) => isUrl(source)),
  );
  const gate = (Array.isArray(map?.processes) ? map.processes : []).find(
    (step) =>
      step.kind !== 'policy' &&
      step.team.trim().toLowerCase() !== (action.support_group ?? '').trim().toLowerCase(),
  );
  const unknown = (map?.teams ?? []).find((team) => team.provides === NOT_AVAILABLE);
  const detailed = ['grounded', 'partial'].includes(action.grounding?.level ?? '');
  const found: Blocker[] = [
    ...requests
      .filter((item) => !item.found)
      .slice(0, 1)
      .map((item) => ({
        kind: 'no_contact' as const,
        text: `no contact found for ${short(item.team)}`,
        sources: sourceOfTeam(item.team),
      })),
    ...(gate === undefined
      ? []
      : [
          {
            kind: 'process_gate' as const,
            text: `needs ${gate.kind} by ${short(gate.team)}`,
            sources: [gate.source],
          },
        ]),
    ...(unknown === undefined
      ? []
      : [
          {
            kind: 'undocumented_services' as const,
            text: `services of ${short(unknown.name)} not documented`,
            sources: sourceOfTeam(unknown.name),
          },
        ]),
    ...(unchecked === undefined
      ? []
      : [
          {
            kind: 'unverified_sources' as const,
            text: `contact of ${short(unchecked.team)} not checked offline`,
            sources: unchecked.sources,
          },
        ]),
    ...(detailed && map === undefined
      ? [{ kind: 'missing_context' as const, text: 'no context map', sources: [] }]
      : []),
  ];
  return found;
};

const KIND_RANK: BlockerKind[] = [
  'no_contact',
  'process_gate',
  'undocumented_services',
  'unverified_sources',
  'missing_context',
];

// The most relevant blocker of an action as a short warning for the Details cell of the tables,
// linked to the document behind it when there is one.
export const warningOf = (action: Action, ctx: PlanContext): string | null => {
  const [first] = blockersOf(action);
  return first === undefined
    ? null
    : withSources(rich(`Warning: ${trimWords(first.text, CHAT_WORDS - 1)}`), first.sources, ctx);
};

// The most relevant blockers of the plan, one per action: at most 4 short lines.
export const blockersSection = (
  ctx: PlanContext,
  positions: ReadonlyMap<string, number>,
): string[] => {
  const items = ctx.file.records
    .flatMap((action) => {
      const [first] = blockersOf(action);
      return first === undefined ? [] : [{ action, blocker: first }];
    })
    .sort((a, b) => KIND_RANK.indexOf(a.blocker.kind) - KIND_RANK.indexOf(b.blocker.kind));
  if (items.length === 0) return [];
  return [
    '',
    '## Blockers',
    '',
    ...items
      .slice(0, BLOCKERS_SHOWN)
      .map(
        ({ action, blocker }) =>
          `- ${mdLink(`Action ${positions.get(action.key) ?? 0}`, anchorOf(headingOf(action, positions.get(action.key) ?? 0)))}: ${withSources(escapeMarkdown(trimWords(blocker.text, REPORT_WORDS - 3)), blocker.sources, ctx)}`,
      ),
  ];
};
