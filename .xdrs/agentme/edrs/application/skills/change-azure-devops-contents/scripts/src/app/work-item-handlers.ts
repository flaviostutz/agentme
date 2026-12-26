import { COMMENTS_API_VERSION, DEFAULT_BODY_FIELD } from '../shared/constants';

import type { Handler, Item, ItemResult } from './batch';
import { requireFields } from './batch';
import type { Deps } from './ports';
import { plainText, rest } from './rest';
import { parseProjectUrl, parseWorkItemUrl } from './urls';

type WorkItemRelation = { rel: string; url: string };
type WorkItem = {
  id: number;
  rev: number;
  fields: Record<string, unknown>;
  relations?: WorkItemRelation[];
};
type WorkItemComment = { id: number; text?: string };

const JSON_PATCH = 'application/json-patch+json';
const MAX_COMMENT_PAGES = 20;

const toHtml = (deps: Deps, markdown: string): string => {
  const html = deps.markdown.toHtml(markdown);
  if (html === undefined) {
    throw new Error(
      'pandoc is required to convert markdown to the HTML Azure DevOps stores; install it (brew install pandoc)',
    );
  }
  return html;
};

const field = (workItem: WorkItem, name: string): string => {
  const value = workItem.fields[name];
  return typeof value === 'string' ? value : '';
};

const optionalString = (item: Item, name: string): string | undefined => {
  const value = item[name];
  if (value === undefined) return undefined;
  if (typeof value !== 'string' || value === '')
    throw new Error(`item field ${name} must be a non-empty string`);
  return value;
};

const workItemApi = (ref: { orgUrl: string; project: string }, id?: number): string =>
  `${ref.orgUrl}/${ref.project}/_apis/wit/workitems${id === undefined ? '' : `/${id}`}`;

const getWorkItem = async (deps: Deps, uri: string): Promise<WorkItem> =>
  rest<WorkItem>(deps, { method: 'GET', uri });

// A work item that cannot be read back counts as a failed write instead of aborting the batch item.
const readBack = async (deps: Deps, uri: string): Promise<WorkItem | undefined> => {
  try {
    return await getWorkItem(deps, uri);
  } catch {
    return undefined;
  }
};

const listComments = async (deps: Deps, uri: string): Promise<WorkItemComment[]> => {
  const comments: WorkItemComment[] = [];
  let token: string | undefined;
  for (let page = 0; page < MAX_COMMENT_PAGES; page += 1) {
    const suffix = token === undefined ? '' : `&continuationToken=${encodeURIComponent(token)}`;
    const response = await rest<{ comments?: WorkItemComment[]; continuationToken?: string }>(
      deps,
      {
        method: 'GET',
        uri: `${uri}?$top=200${suffix}`,
        version: COMMENTS_API_VERSION,
      },
    );
    comments.push(...(response.comments ?? []));
    token = response.continuationToken;
    if (!token) break;
  }
  return comments;
};

export const workItemCommentCreate: Handler = async (item, deps) => {
  const { workItemUrl, body } = requireFields(item, ['workItemUrl', 'body']);
  const ref = parseWorkItemUrl(workItemUrl as string);
  const uri = `${workItemApi(ref, ref.id)}/comments`;
  const html = toHtml(deps, body as string);
  const has = async (): Promise<boolean> => {
    const comments = await listComments(deps, uri);
    return comments.some((comment) => plainText(comment.text) === plainText(html));
  };
  if (await has()) return { status: 'already-present', url: ref.webUrl };
  await rest(deps, { method: 'POST', uri, version: COMMENTS_API_VERSION, body: { text: html } });
  // A zero exit from `az rest` is not proof the write persisted; always read back.
  if (!(await has()))
    return { status: 'error', error: 'write exited 0 but the comment is missing on read-back' };
  return { status: 'verified', url: ref.webUrl };
};

// Updates title and/or body unless the work item changed since it was read (stale guard on rev).
export const workItemUpdate: Handler = async (item, deps) => {
  const { workItemUrl } = requireFields(item, ['workItemUrl']);
  const expectedRev = Number(item['expectedRev']);
  if (!Number.isInteger(expectedRev))
    throw new Error('item field expectedRev must be the integer rev read earlier');
  const title = optionalString(item, 'title');
  const markdown = optionalString(item, 'body');
  const bodyField = optionalString(item, 'bodyField') ?? DEFAULT_BODY_FIELD;
  if (title === undefined && markdown === undefined)
    throw new Error('item needs at least one of title or body');
  const ref = parseWorkItemUrl(workItemUrl as string);
  const uri = workItemApi(ref, ref.id);
  const html = markdown === undefined ? undefined : toHtml(deps, markdown);
  const matches = (workItem: WorkItem): boolean =>
    (title === undefined || title === field(workItem, 'System.Title')) &&
    (html === undefined || plainText(html) === plainText(field(workItem, bodyField)));
  const current = await getWorkItem(deps, uri);
  if (matches(current)) return { status: 'already-present', url: ref.webUrl, rev: current.rev };
  if (current.rev !== expectedRev) {
    return {
      status: 'error',
      error: `stale: the work item changed after it was read (rev is ${current.rev}, expected ${expectedRev}); read it again and review the changes before writing`,
    };
  }
  const operations: Record<string, unknown>[] = [{ op: 'test', path: '/rev', value: expectedRev }];
  if (title !== undefined)
    operations.push({ op: 'add', path: '/fields/System.Title', value: title });
  if (html !== undefined) operations.push({ op: 'add', path: `/fields/${bodyField}`, value: html });
  await rest(deps, { method: 'PATCH', uri, body: operations, contentType: JSON_PATCH });
  const after = await getWorkItem(deps, uri);
  if (!matches(after))
    return { status: 'error', error: 'write exited 0 but the work item differs on read-back' };
  return { status: 'verified', url: ref.webUrl, rev: after.rev };
};

const TAGS_FIELD = 'System.Tags';

const splitTags = (value: string): string[] =>
  value
    .split(';')
    .map((tag) => tag.trim())
    .filter((tag) => tag !== '');

// Accepts an array of tags or a semicolon-joined string; always returns a list without duplicates.
const optionalTags = (item: Item): string[] | undefined => {
  const value = item['tags'];
  if (value === undefined) return undefined;
  const list = Array.isArray(value) ? value.flatMap((tag) => splitTags(String(tag))) : undefined;
  const tags = typeof value === 'string' ? splitTags(value) : list;
  if (tags === undefined || tags.length === 0)
    throw new Error('item field tags must be a non-empty array of strings or a ";"-joined string');
  return [...new Map(tags.map((tag) => [tag.toLowerCase(), tag])).values()];
};

const PRIORITY_FIELD = 'Microsoft.VSTS.Common.Priority';

const optionalPriority = (item: Item): number | undefined => {
  const value = item['priority'];
  if (value === undefined) return undefined;
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1)
    throw new Error('item field priority must be a positive integer');
  return value;
};

const PARENT_LINK = 'System.LinkTypes.Hierarchy-Reverse';

const optionalParentId = (item: Item): number | undefined => {
  const value = item['parentId'];
  if (value === undefined) return undefined;
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1)
    throw new Error('item field parentId must be a positive integer');
  return value;
};

// The parent shows up as the System.Parent field or as a reverse hierarchy relation (read with $expand=relations).
const hasParent = (workItem: WorkItem, parentId: number): boolean =>
  workItem.fields['System.Parent'] === parentId ||
  (workItem.relations ?? []).some(
    (relation) => relation.rel === PARENT_LINK && relation.url.endsWith(`/${parentId}`),
  );

const sameText = (left: string, right: string): boolean =>
  left.toLowerCase() === right.toLowerCase();

const hasTags = (workItem: WorkItem, wanted: readonly string[]): boolean => {
  const current = splitTags(field(workItem, TAGS_FIELD));
  return wanted.every((tag) => current.some((other) => sameText(other, tag)));
};

// Keeps the tags people added and appends the missing wanted ones.
const mergeTags = (workItem: WorkItem, wanted: readonly string[]): string =>
  [
    ...splitTags(field(workItem, TAGS_FIELD)),
    ...wanted.filter((tag) => !hasTags(workItem, [tag])),
  ].join('; ');

type Desired = {
  title?: string;
  html?: string;
  bodyField: string;
  tags?: string[];
  areaPath?: string;
  iterationPath?: string;
  priority?: number;
};

const readDesired = (item: Item, deps: Deps): Desired => {
  const markdown = optionalString(item, 'description') ?? optionalString(item, 'body');
  return {
    title: optionalString(item, 'title'),
    html: markdown === undefined ? undefined : toHtml(deps, markdown),
    bodyField: optionalString(item, 'bodyField') ?? DEFAULT_BODY_FIELD,
    tags: optionalTags(item),
    areaPath: optionalString(item, 'areaPath'),
    iterationPath: optionalString(item, 'iterationPath'),
    priority: optionalPriority(item),
  };
};

// Paths are left out of the read-back check because the server may normalize them.
const satisfies = (workItem: WorkItem, wanted: Desired, withPaths: boolean): boolean =>
  (wanted.title === undefined || wanted.title === field(workItem, 'System.Title')) &&
  (wanted.html === undefined ||
    plainText(wanted.html) === plainText(field(workItem, wanted.bodyField))) &&
  (wanted.tags === undefined || hasTags(workItem, wanted.tags)) &&
  (wanted.priority === undefined || workItem.fields[PRIORITY_FIELD] === wanted.priority) &&
  (!withPaths ||
    ((wanted.areaPath === undefined ||
      sameText(wanted.areaPath, field(workItem, 'System.AreaPath'))) &&
      (wanted.iterationPath === undefined ||
        sameText(wanted.iterationPath, field(workItem, 'System.IterationPath')))));

const fieldOperations = (wanted: Desired, current?: WorkItem): Record<string, unknown>[] => {
  const entries: [string, string | number | undefined][] = [
    ['System.Title', wanted.title],
    [wanted.bodyField, wanted.html],
    [TAGS_FIELD, wanted.tags && mergeTags(current ?? { id: 0, rev: 0, fields: {} }, wanted.tags)],
    ['System.AreaPath', wanted.areaPath],
    ['System.IterationPath', wanted.iterationPath],
    [PRIORITY_FIELD, wanted.priority],
  ];
  return entries
    .filter((entry): entry is [string, string | number] => entry[1] !== undefined)
    .map(([name, value]) => ({ op: 'add', path: `/fields/${name}`, value }));
};

const upsertUpdate = async (item: Item, deps: Deps, expectedRev: number): Promise<ItemResult> => {
  const ref = parseWorkItemUrl(String(item['workItemUrl']));
  const wanted = readDesired(item, deps);
  if (fieldOperations(wanted).length === 0)
    throw new Error(
      'item needs at least one of title, description, tags, areaPath, iterationPath or priority',
    );
  const uri = workItemApi(ref, ref.id);
  const current = await getWorkItem(deps, uri);
  const summary = { id: ref.id, url: ref.webUrl };
  if (satisfies(current, wanted, true))
    return { status: 'already-present', ...summary, rev: current.rev };
  if (current.rev !== expectedRev) {
    return {
      status: 'error',
      ...summary,
      rev: current.rev,
      error: `stale: the work item changed after it was read (rev is ${current.rev}, expected ${expectedRev}); read it again and review the changes before writing`,
    };
  }
  const operations = [
    { op: 'test', path: '/rev', value: expectedRev },
    ...fieldOperations(wanted, current),
  ];
  await rest(deps, { method: 'PATCH', uri, body: operations, contentType: JSON_PATCH });
  const after = await getWorkItem(deps, uri);
  if (!satisfies(after, wanted, false))
    return {
      status: 'error',
      ...summary,
      error: 'write exited 0 but the work item differs on read-back',
    };
  return { status: 'verified', ...summary, rev: after.rev };
};

const upsertCreate = async (item: Item, deps: Deps): Promise<ItemResult> => {
  const { type, title } = requireFields(item, ['type', 'title']);
  const anchor = optionalString(item, 'projectUrl') ?? optionalString(item, 'workItemUrl');
  if (anchor === undefined)
    throw new Error('item needs projectUrl to create, or workItemUrl and expectedRev to update');
  const ref = item['projectUrl'] === undefined ? parseWorkItemUrl(anchor) : parseProjectUrl(anchor);
  const project = `${ref.orgUrl}/${ref.project}`;
  const wanted = readDesired(item, deps);
  const parentId = optionalParentId(item);
  const parentOperations =
    parentId === undefined
      ? []
      : [
          {
            op: 'add',
            path: '/relations/-',
            value: { rel: PARENT_LINK, url: `${ref.orgUrl}/_apis/wit/workItems/${parentId}` },
          },
        ];
  const created = await rest<WorkItem>(deps, {
    method: 'POST',
    uri: `${project}/_apis/wit/workitems/$${encodeURIComponent(type)}`,
    body: [...fieldOperations({ ...wanted, title }), ...parentOperations],
    contentType: JSON_PATCH,
  });
  const url = `${project}/_workitems/edit/${created.id}`;
  const readUri = workItemApi(ref, created.id);
  const after = await readBack(
    deps,
    parentId === undefined ? readUri : `${readUri}?$expand=relations`,
  );
  if (
    !after ||
    !satisfies(after, { ...wanted, title }, false) ||
    (parentId !== undefined && !hasParent(after, parentId))
  ) {
    return {
      status: 'error',
      id: created.id,
      url,
      error: 'write exited 0 but the work item is missing or differs on read-back',
    };
  }
  return { status: 'verified', id: after.id, url, rev: after.rev };
};

// Updates the work item when workItemUrl comes with expectedRev (stale guard), otherwise creates one.
// No title de-duplication: the caller decides whether the item already exists.
export const workItemUpsert: Handler = async (item, deps) => {
  if (item['expectedRev'] === undefined) return upsertCreate(item, deps);
  const expectedRev = Number(item['expectedRev']);
  if (!Number.isInteger(expectedRev))
    throw new Error('item field expectedRev must be the integer rev read earlier');
  requireFields(item, ['workItemUrl']);
  return upsertUpdate(item, deps, expectedRev);
};

const escapeWiql = (text: string): string => text.replaceAll("'", "''");

// Creates a work item unless one with the same type and title exists in the project, then reads it back.
export const workItemCreate: Handler = async (item, deps) => {
  const { workItemUrl, type, title, body } = requireFields(item, [
    'workItemUrl',
    'type',
    'title',
    'body',
  ]);
  const areaPath = optionalString(item, 'areaPath');
  const iterationPath = optionalString(item, 'iterationPath');
  const ref = parseWorkItemUrl(workItemUrl as string);
  const project = `${ref.orgUrl}/${ref.project}`;
  const html = toHtml(deps, body as string);
  const query = `SELECT [System.Id] FROM WorkItems WHERE [System.TeamProject] = @project AND [System.WorkItemType] = '${escapeWiql(type as string)}' AND [System.Title] = '${escapeWiql(title as string)}'`;
  const wiql = await rest<{ workItems?: { id: number }[] }>(deps, {
    method: 'POST',
    uri: `${project}/_apis/wit/wiql`,
    body: { query },
  });
  const found = wiql.workItems?.[0];
  const webUrl = (id: number): string => `${project}/_workitems/edit/${id}`;
  if (found) return { status: 'already-present', id: found.id, url: webUrl(found.id) };
  const operations: Record<string, unknown>[] = [
    { op: 'add', path: '/fields/System.Title', value: title },
    { op: 'add', path: '/fields/System.Description', value: html },
  ];
  if (areaPath !== undefined)
    operations.push({ op: 'add', path: '/fields/System.AreaPath', value: areaPath });
  if (iterationPath !== undefined)
    operations.push({ op: 'add', path: '/fields/System.IterationPath', value: iterationPath });
  const created = await rest<WorkItem>(deps, {
    method: 'POST',
    uri: `${project}/_apis/wit/workitems/$${encodeURIComponent(type as string)}`,
    body: operations,
    contentType: JSON_PATCH,
  });
  const after = await readBack(deps, workItemApi(ref, created.id));
  if (
    !after ||
    field(after, 'System.Title') !== title ||
    plainText(field(after, 'System.Description')) !== plainText(html)
  ) {
    return {
      status: 'error',
      error: 'write exited 0 but the work item is missing or differs on read-back',
      id: created.id,
    };
  }
  return { status: 'verified', id: after.id, url: webUrl(after.id), rev: after.rev };
};
