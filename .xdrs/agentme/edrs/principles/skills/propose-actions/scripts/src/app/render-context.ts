// The "Context map" and "Request to team" sections of actions.md, and the blockers shown next to an
// action. All text comes from the analysis, so it is escaped and never read as Markdown or instructions.
import { NOT_FOUND_CONTACT } from '../shared/constants';
import { escapeMarkdown } from '../shared/skill-commons';
import type { Action, ContextMap, TeamRequest } from '../shared/skill-commons';

import { cell, hrefOf, mdLink, rich, sourceLink, table, withSources } from './render-common';
import type { PlanContext } from './render-common';
import { isUrl } from './validate-context';

const CHAT_WORDS = 10;

const NOT_AVAILABLE = 'not_available';

const linkOf = sourceLink;

const sourcesOf = (values: readonly string[], ctx: PlanContext): string =>
  values.length === 0 ? '-' : values.map((value) => linkOf(value, ctx)).join(', ');

const trimWords = (text: string, words: number): string =>
  text.split(/\s+/u).filter(Boolean).slice(0, words).join(' ');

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

const providedBy = (team: ContextMap['teams'][number], ctx: PlanContext): string => {
  if (team.provides === NOT_AVAILABLE) return '_services not available_';
  if (!Array.isArray(team.provides) || team.provides.length === 0) return '-';
  return team.provides
    .map((item) => `${rich(item.service)} (${linkOf(item.source, ctx)})`)
    .join('<br>');
};

// The teams and what each does: the work split, plus the teams that only have a role or services.
const workSplit = (map: ContextMap, ctx: PlanContext): string[] => {
  const split = map.work_split ?? [];
  const named = new Set(split.map((item) => item.team.trim().toLowerCase()));
  const rows = [
    ...split.map((item) => {
      const team = map.teams.find(
        (value) => value.name.trim().toLowerCase() === item.team.trim().toLowerCase(),
      );
      return [
        rich(item.team),
        team === undefined ? '-' : cell(team.role),
        rich(item.work),
        cell(item.impact),
        team === undefined ? '-' : providedBy(team, ctx),
        linkOf(item.based_on, ctx),
      ];
    }),
    ...map.teams
      .filter((team) => !named.has(team.name.trim().toLowerCase()))
      .map((team) => [
        `${rich(team.name)}${team.status === 'proposed' ? ' (proposed)' : ''}`,
        cell(team.role),
        '-',
        '-',
        providedBy(team, ctx),
        team.source === undefined ? '-' : linkOf(team.source, ctx),
      ]),
  ];
  return rows.length === 0
    ? []
    : [
        '**Teams and work split**',
        '',
        ...table(['Team', 'Role', 'Work', 'Impact', 'Provides', 'Source'], rows),
      ];
};

export const contextSection = (action: Action, ctx: PlanContext): string[] => {
  const map = action.context_map;
  if (map === undefined) return [];
  return [
    '#### Context map',
    '',
    `**Component:** ${rich(map.component)}`,
    '',
    `**Architecture:** ${withSources(rich(map.architecture), map.sources ?? [], ctx)}`,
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
    ...workSplit(map, ctx).flatMap((line, index) => (index === 0 ? ['', line] : [line])),
    ...processLines(map, ctx),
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

// The most relevant blocker of an action as a short warning for the Details cell of the tables,
// linked to the document behind it when there is one.
export const warningOf = (action: Action, ctx: PlanContext): string | null => {
  const [first] = blockersOf(action);
  return first === undefined
    ? null
    : withSources(rich(`Warning: ${trimWords(first.text, CHAT_WORDS - 1)}`), first.sources, ctx);
};
