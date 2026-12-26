import {
  DEFAULT_SINCE_DAYS,
  DEFAULT_WORK_ITEMS,
  MAX_SINCE_DAYS,
  MAX_WORK_ITEMS,
  WORK_ITEMS_BATCH,
} from '../shared/constants';
import { usageError } from '../shared/errors';
import { printHelpIfRequested } from '../shared/skill-commons';

import { intOption, optionalString, parseArgs, requireString } from './args';
import type { Deps } from './ports';
import { restGet, restQuery } from './rest';
import { parseProjectUrl } from './urls';

const USAGE =
  'work-items-list --project-url <url> [--since-days <1-365>] [--tag <tag>] [--area-path <path>] [--limit <1-1000>]';
const FIELDS = [
  'System.WorkItemType',
  'System.Title',
  'System.State',
  'System.Tags',
  'System.Description',
  'System.CreatedDate',
  'System.ChangedDate',
];

type WorkItem = { id: number; rev: number; fields: Record<string, unknown> };

const escapeWiql = (text: string): string => text.replaceAll("'", "''");

const text = (fields: Record<string, unknown>, key: string): string => {
  const value = fields[key];
  return typeof value === 'string' ? value : '';
};

const splitTags = (value: string): string[] =>
  value
    .split(';')
    .map((tag) => tag.trim())
    .filter((tag) => tag !== '');

const wiqlOf = (sinceDays: number, tag: string | undefined, areaPath: string | undefined): string =>
  [
    'SELECT [System.Id] FROM WorkItems WHERE [System.TeamProject] = @project',
    `AND [System.ChangedDate] >= @Today - ${sinceDays}`,
    ...(areaPath === undefined ? [] : [`AND [System.AreaPath] UNDER '${escapeWiql(areaPath)}'`]),
    ...(tag === undefined ? [] : [`AND [System.Tags] CONTAINS '${escapeWiql(tag)}'`]),
    'ORDER BY [System.ChangedDate] DESC',
  ].join(' ');

const readBatches = async (
  deps: Deps,
  apiBase: string,
  ids: readonly number[],
): Promise<WorkItem[]> => {
  const items: WorkItem[] = [];
  for (let start = 0; start < ids.length; start += WORK_ITEMS_BATCH) {
    const batch = ids.slice(start, start + WORK_ITEMS_BATCH).join(',');
    const page = await restGet<{ value?: WorkItem[] }>(
      deps.az,
      `${apiBase}/wit/workitems?ids=${batch}&fields=${FIELDS.join(',')}`,
    );
    items.push(...(page.value ?? []));
  }
  return items;
};

// Lists work items of one project created or changed in the last N days (a creation counts as a change),
// optionally under an area path and with an exact tag. Read-only: WIQL is a POST that only queries.
export const runWorkItemsList = async (argv: readonly string[], deps: Deps): Promise<number> => {
  if (
    printHelpIfRequested(
      argv,
      USAGE,
      deps.output,
      'work-items-list --project-url https://dev.azure.com/contoso/Widgets --since-days 30 --tag generated',
    )
  )
    return 0;
  const parsed = parseArgs(argv);
  const ref = parseProjectUrl(requireString(parsed, 'project-url', USAGE));
  const sinceDays = intOption(parsed, 'since-days', {
    min: 1,
    max: MAX_SINCE_DAYS,
    fallback: DEFAULT_SINCE_DAYS,
  });
  const limit = intOption(parsed, 'limit', {
    min: 1,
    max: MAX_WORK_ITEMS,
    fallback: DEFAULT_WORK_ITEMS,
  });
  const tag = optionalString(parsed, 'tag');
  if (tag?.includes(';')) throw usageError('--tag takes one tag without ";"');
  const areaPath = optionalString(parsed, 'area-path');
  const query = wiqlOf(sinceDays, tag, areaPath);
  // One extra id tells whether the limit cut the list.
  const found = await restQuery<{ workItems?: { id: number }[] }>(
    deps.az,
    `${ref.apiBase}/wit/wiql?$top=${limit + 1}`,
    { query },
  );
  const ids = (found.workItems ?? []).map((item) => item.id);
  const wanted = tag?.toLowerCase();
  const details = await readBatches(deps, ref.apiBase, ids.slice(0, limit));
  const items = details
    .map((item) => ({
      id: item.id,
      rev: item.rev,
      type: text(item.fields, 'System.WorkItemType'),
      title: text(item.fields, 'System.Title'),
      state: text(item.fields, 'System.State'),
      tags: splitTags(text(item.fields, 'System.Tags')),
      description: text(item.fields, 'System.Description'),
      url: `${ref.webBase}/_workitems/edit/${item.id}`,
      createdDate: text(item.fields, 'System.CreatedDate'),
      changedDate: text(item.fields, 'System.ChangedDate'),
    }))
    .filter(
      (item) => wanted === undefined || item.tags.some((name) => name.toLowerCase() === wanted),
    )
    .sort((left, right) => right.changedDate.localeCompare(left.changedDate));
  const output = {
    org: ref.org,
    project: ref.projectName,
    sinceDays,
    tag: tag ?? null,
    areaPath: areaPath ?? null,
    query,
    count: items.length,
    truncated: ids.length > limit,
    workItems: items,
  };
  deps.output.out(`${JSON.stringify(output, null, 2)}\n`);
  return 0;
};
