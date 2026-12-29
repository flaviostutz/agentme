// Builds the work item content of one action from redactRecord output only: sensitive and
// deny-listed attributes never reach the title, the description or the tags (agentme-edr-021 rule 08).
import { createHash } from 'node:crypto';

import { MAX_TITLE_CHARS, MIN_LEAK_CHARS } from '../shared/constants';
import { escapeMarkdown, redactRecord } from '../shared/skill-commons';
import type { Action, ActionsFile } from '../shared/skill-commons';

import type { Destination } from './config';
import { findUnsafeAttributes } from './unsafe-attributes';

export type Payload = {
  title: string;
  description: string;
  tags: string[];
  areaPath?: string;
  iterationPath?: string;
  priority?: number;
  hash: string;
};

export type PayloadResult = { payload?: Payload; blocked?: string; warnings: string[] };

type Json = Record<string, unknown>;

const isObject = (value: unknown): value is Json =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const oneLine = (value: unknown): string =>
  (typeof value === 'string' ? value : JSON.stringify(value)).replaceAll(/\s+/g, ' ').trim();

const scalar = (value: unknown): string => {
  if (Array.isArray(value) && value.every((item) => typeof item !== 'object')) {
    return value.map((item) => oneLine(item)).join(', ');
  }
  return oneLine(value);
};

// Only http(s) links are rendered as links; anything else stays plain text.
const link = (label: string, url: string): string =>
  /^https?:\/\//i.test(url)
    ? `[${escapeMarkdown(label)}](${url.replaceAll(/[\s()]/g, encodeURIComponent)})`
    : `${label} (${url})`;

const items = (value: unknown): Json[] => (Array.isArray(value) ? value.filter(isObject) : []);

const affectedLine = (item: Json): string => {
  const where = item.where === undefined ? '' : ` (${scalar(item.where)})`;
  const change = item.change === undefined ? '' : `: ${scalar(item.change)}`;
  const source = item.source === undefined ? '' : ` [source: ${scalar(item.source)}]`;
  return `- ${scalar(item.element ?? '-')}${where}${change}${source}`;
};

const guideLine = (item: Json): string => {
  const label = scalar(item.label ?? item.url ?? 'guide');
  const target = typeof item.url === 'string' ? link(label, item.url) : label;
  return `- ${target}${item.use === undefined ? '' : ` - ${scalar(item.use)}`}`;
};

const NOT_FOUND_CONTACT = 'How to contact the team was not found.';
const CONTEXT_ATTRIBUTES = new Set(['context_map', 'team_request']);

const sourced = (text: string, source: unknown): string =>
  source === undefined ? text : `${text} [source: ${scalar(source)}]`;

const listOf = (value: unknown, line: (item: Json) => string): string[] =>
  items(value).map((item) => line(item));

const contextLines = (value: unknown): string[] => {
  if (!isObject(value)) return [];
  const processes = Array.isArray(value.processes)
    ? listOf(value.processes, (item) =>
        sourced(
          `- ${scalar(item.team)}, ${scalar(item.kind)} before ${scalar(item.before)}: ${scalar(item.step)}`,
          item.source,
        ),
      )
    : ['- not available: no review, intake or approval process documented'];
  return [
    `Component: ${scalar(value.component ?? '-')}`,
    `Architecture: ${scalar(value.architecture ?? '-')}`,
    '',
    'Teams:',
    ...listOf(value.teams, (item) =>
      sourced(`- ${scalar(item.name)} (${scalar(item.role)})`, item.source),
    ),
    '',
    'Process steps:',
    ...processes,
    ...(items(value.work_split).length === 0
      ? []
      : [
          '',
          'Work split:',
          ...listOf(value.work_split, (item) =>
            sourced(
              `- ${scalar(item.team)} (${scalar(item.impact)}): ${scalar(item.work)}`,
              item.based_on,
            ),
          ),
        ]),
    ...(Array.isArray(value.verified_against)
      ? ['', `Verified against: ${scalar(value.verified_against)}`]
      : []),
  ];
};

const requestLines = (value: unknown): string[] =>
  listOf(value, (item) => {
    if (item.found !== true) return `- ${scalar(item.team)}: ${NOT_FOUND_CONTACT}`;
    const channel = item.channel === undefined ? '' : ` Channel: ${scalar(item.channel)}.`;
    const needs = item.required_info === undefined ? '' : ` Needs: ${scalar(item.required_info)}.`;
    return `- ${scalar(item.team)}: ${scalar(item.how_to_ask ?? '-')}${channel}${needs} Sources: ${scalar(item.sources ?? [])}`;
  });

// The report section of an action without the blocks of the context map and of the team request.
const withoutContext = (section: string): string =>
  section
    .split(/(?=^#### )/mu)
    .filter((block) => !/^#### (Context map|Request to team)\b/u.test(block))
    .join('');

const HANDLED = new Set([
  'key',
  'title',
  'findings',
  'support_group',
  'team_status',
  'sensitive',
  'change',
  'changelog',
  'executive_summary',
  'description',
  'affected_elements',
  'how_to_guides',
  'how_to_test',
  ...CONTEXT_ATTRIBUTES,
  'severity',
  'urgency',
  'target',
  'assumed',
]);

const section = (heading: string, lines: string[]): string[] =>
  lines.length === 0 ? [] : [`## ${heading}`, ...lines, ''];

const text = (value: unknown): string[] =>
  typeof value === 'string' && value.trim() !== '' ? [value.trim()] : [];

const whenLines = (attributes: Json): string[] => {
  const target = isObject(attributes.target) ? attributes.target : {};
  const parts = [
    attributes.severity === undefined ? undefined : `Severity: ${scalar(attributes.severity)}`,
    attributes.urgency === undefined ? undefined : `Urgency: ${scalar(attributes.urgency)}`,
    target.date === undefined ? undefined : `Target date: ${scalar(target.date)}`,
  ].filter((part): part is string => part !== undefined);
  return parts.length === 0 ? [] : [parts.join('. '), ''];
};

const detailLines = (attributes: Json): string[] => [
  ...Object.entries(attributes)
    .filter(([name]) => !HANDLED.has(name))
    .map(([name, value]) => `- ${name}: ${scalar(value)}`),
  ...(Array.isArray(attributes.assumed) && attributes.assumed.length > 0
    ? [`- assumed values (not read from the source): ${scalar(attributes.assumed)}`]
    : []),
];

const footerLines = (attributes: Json, generator: string, planDate: string): string[] => {
  const refs = items(attributes.findings).map(
    (ref) => `${scalar(ref.producer)}:${scalar(ref.key)}`,
  );
  return [
    '---',
    '',
    `- Action key: ${escapeMarkdown(String(attributes.key))}`,
    `- Findings: ${refs.length === 0 ? 'not published' : escapeMarkdown(refs.join(', '))}`,
    `- Plan date: ${planDate}`,
    `- Generated by: ${escapeMarkdown(generator)}`,
  ];
};

// The request that a team has not received as a work item, written in the check task of the team
// of the findings: only steps, affected elements and how to test, from redacted attributes.
export type Request = { team: string; proposed: boolean; lines: string[] };

export const requestOf = (file: ActionsFile, owner: Action): Request | undefined => {
  if (owner.sensitive === true) return undefined;
  const { attributes } = redactRecord(file, owner);
  const elements = items(attributes.affected_elements).map((item) => affectedLine(item));
  const lines = [
    ...text(attributes.description),
    ...(elements.length === 0 ? [] : ['', 'Affected elements:', ...elements]),
    ...text(attributes.how_to_test).map((test) => `How to test: ${test}`),
  ];
  return lines.length === 0
    ? undefined
    : {
        team: scalar(attributes.support_group ?? 'another team'),
        proposed: owner.team_status === 'proposed',
        lines,
      };
};

const requestSections = (requests: readonly Request[]): string[] =>
  requests.flatMap((request) =>
    section(
      `Request to ${escapeMarkdown(request.team)} (${request.proposed ? 'proposed team, ' : ''}no work item)`,
      request.lines,
    ),
  );

const structuredBody = (
  attributes: Json,
  generator: string,
  planDate: string,
  requests: readonly Request[],
): string =>
  [
    ...text(attributes.executive_summary),
    ...(attributes.executive_summary === undefined ? [] : ['']),
    ...whenLines(attributes),
    ...section('Steps', text(attributes.description)),
    ...section(
      'Affected elements',
      items(attributes.affected_elements).map((item) => affectedLine(item)),
    ),
    ...section(
      'How-to guides',
      items(attributes.how_to_guides).map((item) => guideLine(item)),
    ),
    ...section('How to test', text(attributes.how_to_test)),
    ...section('Context map', contextLines(attributes.context_map)),
    ...section('Request to team', requestLines(attributes.team_request)),
    ...requestSections(requests),
    ...section('Details', detailLines(attributes)),
    ...footerLines(attributes, generator, planDate),
    '',
  ].join('\n');

const summaryLines = (attributes: Json): string[] => {
  const summary = text(attributes.executive_summary);
  const hasDetails = typeof attributes.details === 'string' && attributes.details.trim() !== '';
  // actions.md shows the summary itself when the action has its own details text.
  return hasDetails || summary.length === 0 ? [] : [...summary, ''];
};

// With a report section (the text of the action in actions.md) the section is the body, after the
// summary and the dates that the section does not repeat; the requests to unpublished teams and the
// footer follow it.
export const bodyOf = (
  attributes: Json,
  generator: string,
  planDate: string,
  requests: readonly Request[] = [],
  reportSection?: string,
): string =>
  reportSection === undefined
    ? structuredBody(attributes, generator, planDate, requests)
    : [
        ...summaryLines(attributes),
        ...whenLines(attributes),
        reportSection,
        '',
        ...requestSections(requests),
        ...footerLines(attributes, generator, planDate),
        '',
      ].join('\n');

// Values found at an attribute path such as `affected_elements[].source`.
const valuesAt = (value: unknown, path: string): unknown[] => {
  const [head, ...rest] = path.split('.');
  if (head === undefined) return [value];
  const isList = head.endsWith('[]');
  const child = isObject(value) ? value[isList ? head.slice(0, -2) : head] : undefined;
  const next = rest.join('.');
  const children = isList ? (Array.isArray(child) ? child : []) : [child];
  return children.flatMap((item) => (next === '' ? [item] : valuesAt(item, next)));
};

const stringsIn = (value: unknown): string[] => {
  if (typeof value === 'string') return [value.trim()];
  if (Array.isArray(value)) return value.flatMap((item) => stringsIn(item));
  return isObject(value) ? Object.values(value).flatMap((item) => stringsIn(item)) : [];
};

// A verbatim copy of an omitted attribute inside the published text is still a leak.
const leakedPath = (record: Action, omitted: string[], published: string): string | undefined =>
  omitted.find((path) =>
    valuesAt(record, path)
      .flatMap((value) => stringsIn(value))
      .some((value) => value.length >= MIN_LEAK_CHARS && published.includes(value)),
  );

const tagOf = (text: string): string => text.replaceAll(/[;,]/g, '-').trim();

// Tags of a work item: the action key and the generator, or, when the config has a `marker_tag`, only
// the name of the publishing skill and the marker (the action key is then read from the footer).
export type Tagging = { skillName: string; markerTag: string };

const tagsOf = (key: string, generator: string, tagging?: Tagging): string[] => {
  const tags = (
    tagging === undefined
      ? [tagOf(key), tagOf(generator)]
      : [tagOf(tagging.skillName), tagOf(tagging.markerTag)]
  ).filter((tag) => tag !== '');
  return tags.filter(
    (tag, index) => tags.findIndex((other) => other.toLowerCase() === tag.toLowerCase()) === index,
  );
};

const hashOf = (payload: Omit<Payload, 'hash'>, destination: Destination, type: string): string =>
  createHash('sha256')
    .update(JSON.stringify({ payload, backlog: destination.backlogUrl, type }))
    .digest('hex')
    .slice(0, 16);

export const buildPayload = (
  file: ActionsFile,
  action: Action,
  destination: Destination,
  type: string,
  planDate: string,
  priority?: number,
  requests: readonly Request[] = [],
  options: { reportSection?: string; tagging?: Tagging | undefined } = {},
): PayloadResult => {
  const { attributes: redacted, omitted } = redactRecord(file, action);
  // The context map and the team request are not published for a sensitive action (rule 08).
  const sensitive = action.sensitive === true;
  const attributes = Object.fromEntries(
    Object.entries(redacted).filter(([name]) => !sensitive || !CONTEXT_ATTRIBUTES.has(name)),
  );
  const unsafe = findUnsafeAttributes(file, attributes);
  if (unsafe.length > 0) {
    return { blocked: `unsafe attributes in the payload: ${unsafe.join(', ')}`, warnings: [] };
  }
  const reportSection =
    sensitive && options.reportSection !== undefined
      ? withoutContext(options.reportSection)
      : options.reportSection;
  const description = bodyOf(attributes, file.generator, planDate, requests, reportSection);
  const rawTitle = oneLine(action.title);
  const leak = leakedPath(action, omitted, `${rawTitle}\n${description}`);
  if (leak !== undefined) {
    return {
      blocked: `the text of the omitted attribute ${leak} appears in the published text`,
      warnings: [],
    };
  }
  const truncated = rawTitle.length > MAX_TITLE_CHARS;
  const base = {
    title: truncated ? `${rawTitle.slice(0, MAX_TITLE_CHARS - 1)}…` : rawTitle,
    description,
    tags: tagsOf(action.key, file.generator, options.tagging),
    ...(destination.areaPath === undefined ? {} : { areaPath: destination.areaPath }),
    ...(destination.iterationPath === undefined
      ? {}
      : { iterationPath: destination.iterationPath }),
    ...(priority === undefined ? {} : { priority }),
  };
  return {
    payload: { ...base, hash: hashOf(base, destination, type) },
    warnings: truncated
      ? [`${action.key}: the title was cut to ${MAX_TITLE_CHARS} characters`]
      : [],
  };
};
