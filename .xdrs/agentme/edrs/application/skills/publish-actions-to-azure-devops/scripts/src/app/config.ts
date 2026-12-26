// The optional --config file and the routing of an action to a backlog (see SKILL.md).
import { DEFAULT_WORK_ITEM_TYPE } from '../shared/constants';
import { usageError } from '../shared/errors';
import { SEVERITIES } from '../shared/skill-commons';
import type { Severity } from '../shared/skill-commons';

import type { Files } from './ports';

export type Route = {
  support_group: string;
  backlog_url: string;
  area_path?: string;
  iteration_path?: string;
  parent_id?: number;
};

export type PriorityMap = Partial<Record<Severity, number>>;

export type Config = {
  work_item_type?: string;
  // When set, work items carry exactly two tags (the publishing skill and this marker) instead of
  // the action key and the generator, and resync recognises them by the marker and the footer.
  marker_tag?: string;
  routing: Route[];
  priority_by_severity?: PriorityMap;
};

export type RouteFlags = { backlogUrl?: string; areaPath?: string; iterationPath?: string };

export type Destination = {
  backlogUrl: string;
  areaPath?: string;
  iterationPath?: string;
  parentId?: number;
};

const TOP_KEYS = ['work_item_type', 'marker_tag', 'routing', 'priority_by_severity'];

// Work item Priority per action severity; 1 is the most urgent.
export const DEFAULT_PRIORITY_BY_SEVERITY: Record<Severity, number> = {
  critical: 1,
  high: 2,
  medium: 3,
  low: 4,
  info: 4,
};
const ROUTE_KEYS = ['support_group', 'backlog_url', 'area_path', 'iteration_path', 'parent_id'];

type Json = Record<string, unknown>;

const isObject = (value: unknown): value is Json =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const unknownKeys = (object: Json, allowed: readonly string[], where: string): void => {
  const unknown = Object.keys(object).filter((name) => !allowed.includes(name));
  if (unknown.length > 0) {
    throw usageError(
      `${where}: unknown key ${unknown.join(', ')} (allowed: ${allowed.join(', ')})`,
    );
  }
};

const text = (value: unknown, where: string, required: boolean): string | undefined => {
  if (value === undefined && !required) return undefined;
  if (typeof value !== 'string' || value.trim() === '') {
    throw usageError(`${where}: must be a non-empty text`);
  }
  return value.trim();
};

// Backlog URLs are compared without a trailing slash, query or fragment.
export const normalizeBacklogUrl = (url: string, where: string): string => {
  const parsed = ((): URL => {
    try {
      return new URL(url);
    } catch {
      throw usageError(`${where}: ${JSON.stringify(url)} is not a URL`);
    }
  })();
  if (parsed.protocol !== 'https:' || parsed.pathname.replaceAll('/', '') === '') {
    throw usageError(`${where}: expected https://<host>/<organization>/<project>`);
  }
  return `${parsed.origin}${parsed.pathname.replace(/\/+$/, '')}`;
};

const parentIdOf = (value: unknown, where: string): number | undefined => {
  if (value === undefined) return undefined;
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1) {
    throw usageError(`${where}: must be an integer >= 1 (the id of the parent work item)`);
  }
  return value;
};

const routeOf = (value: unknown, file: string, index: number): Route => {
  const where = `${file}: routing[${index}]`;
  if (!isObject(value)) throw usageError(`${where}: must be an object`);
  unknownKeys(value, ROUTE_KEYS, where);
  const area = text(value.area_path, `${where}.area_path`, false);
  const iteration = text(value.iteration_path, `${where}.iteration_path`, false);
  const parent = parentIdOf(value.parent_id, `${where}.parent_id`);
  return {
    support_group: text(value.support_group, `${where}.support_group`, true) ?? '',
    backlog_url: normalizeBacklogUrl(
      text(value.backlog_url, `${where}.backlog_url`, true) ?? '',
      `${where}.backlog_url`,
    ),
    ...(area === undefined ? {} : { area_path: area }),
    ...(iteration === undefined ? {} : { iteration_path: iteration }),
    ...(parent === undefined ? {} : { parent_id: parent }),
  };
};

const priorityMapOf = (value: unknown, file: string): PriorityMap => {
  const where = `${file}: priority_by_severity`;
  if (!isObject(value)) throw usageError(`${where} must be an object`);
  unknownKeys(value, SEVERITIES, where);
  return Object.fromEntries(
    Object.entries(value).map(([severity, priority]) => {
      if (typeof priority !== 'number' || !Number.isInteger(priority) || priority < 1) {
        throw usageError(`${where}.${severity} must be an integer >= 1`);
      }
      return [severity, priority];
    }),
  ) as PriorityMap;
};

export const parseConfig = (source: string, file: string): Config => {
  const parsed = ((): unknown => {
    try {
      return JSON.parse(source);
    } catch (error) {
      throw usageError(`${file}: not valid JSON: ${(error as Error).message}`);
    }
  })();
  if (!isObject(parsed)) throw usageError(`${file}: the config must be a JSON object`);
  unknownKeys(parsed, TOP_KEYS, file);
  const routing = parsed.routing ?? [];
  if (!Array.isArray(routing)) throw usageError(`${file}: routing must be a list`);
  const rows = routing.map((row, index) => routeOf(row, file, index));
  const groups = rows.map((row) => row.support_group.toLowerCase());
  const repeated = groups.find((group, index) => groups.indexOf(group) !== index);
  if (repeated !== undefined)
    throw usageError(`${file}: support_group ${repeated} appears twice in routing`);
  const type = text(parsed.work_item_type, `${file}: work_item_type`, false);
  const marker = text(parsed.marker_tag, `${file}: marker_tag`, false);
  if (marker !== undefined && /[;,]/.test(marker)) {
    throw usageError(`${file}: marker_tag must not contain ; or ,`);
  }
  return {
    routing: rows,
    ...(type === undefined ? {} : { work_item_type: type }),
    ...(marker === undefined ? {} : { marker_tag: marker }),
    ...(parsed.priority_by_severity === undefined
      ? {}
      : { priority_by_severity: priorityMapOf(parsed.priority_by_severity, file) }),
  };
};

export const loadConfig = async (files: Files, path: string | undefined): Promise<Config> =>
  path === undefined ? { routing: [] } : parseConfig(await files.readText(path), path);

// An action without a severity keeps the work item default Priority.
export const priorityOf = (config: Config, severity: Severity | undefined): number | undefined =>
  severity === undefined
    ? undefined
    : (config.priority_by_severity?.[severity] ?? DEFAULT_PRIORITY_BY_SEVERITY[severity]);

export const workItemType = (config: Config, flag: string | undefined): string =>
  flag ?? config.work_item_type ?? DEFAULT_WORK_ITEM_TYPE;

// The flags win over the routing columns; without a matching row the --backlog-url flag is the
// default destination, and without it the action cannot be routed.
export const destinationOf = (
  config: Config,
  flags: RouteFlags,
  supportGroup: string | undefined,
): Destination | undefined => {
  const row = config.routing.find(
    (candidate) => candidate.support_group.toLowerCase() === supportGroup?.trim().toLowerCase(),
  );
  const backlogUrl = row?.backlog_url ?? flags.backlogUrl;
  if (backlogUrl === undefined) return undefined;
  const areaPath = flags.areaPath ?? row?.area_path;
  const iterationPath = flags.iterationPath ?? row?.iteration_path;
  return {
    backlogUrl,
    ...(areaPath === undefined ? {} : { areaPath }),
    ...(iterationPath === undefined ? {} : { iterationPath }),
    ...(row?.parent_id === undefined ? {} : { parentId: row.parent_id }),
  };
};
