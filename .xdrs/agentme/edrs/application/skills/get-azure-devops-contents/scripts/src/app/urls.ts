import { usageError } from '../shared/errors';

export type PrRef = {
  org: string;
  project: string;
  repo: string;
  pr: number;
  orgUrl: string;
  apiBase: string;
  webUrl: string;
};

export type WorkItemRef = {
  org: string;
  // Percent-encoded exactly as it appears in URLs.
  project: string;
  projectName: string;
  id: number;
  orgUrl: string;
  webUrl: string;
};

const PR_PATTERNS = [
  /^https:\/\/dev\.azure\.com\/([^/\s]+)\/([^/\s]+)\/_git\/([^/\s]+)\/pullrequest\/(\d+)(?:[/?#].*)?$/i,
  /^https:\/\/([^./\s]+)\.visualstudio\.com\/([^/\s]+)\/_git\/([^/\s]+)\/pullrequest\/(\d+)(?:[/?#].*)?$/i,
];

const WORK_ITEM_PATTERNS = [
  /^https:\/\/dev\.azure\.com\/([^/\s]+)\/([^/\s]+)\/_workitems\/edit\/(\d+)(?:[/?#].*)?$/i,
  /^https:\/\/([^./\s]+)\.visualstudio\.com\/([^/\s]+)\/_workitems\/edit\/(\d+)(?:[/?#].*)?$/i,
  // Board or backlog link that has a work item open: .../_boards/board/t/Team/Stories?workitem=9
  /^https:\/\/dev\.azure\.com\/([^/\s]+)\/([^/\s]+)\/_(?:boards|backlogs)\/[^?#\s]*\?(?:[^#\s]*&)?workitem=(\d+)(?:[&#].*)?$/i,
  /^https:\/\/([^./\s]+)\.visualstudio\.com\/([^/\s]+)\/_(?:boards|backlogs)\/[^?#\s]*\?(?:[^#\s]*&)?workitem=(\d+)(?:[&#].*)?$/i,
];

const firstMatch = (patterns: readonly RegExp[], url: string): RegExpExecArray | undefined => {
  for (const pattern of patterns) {
    const match = pattern.exec(url);
    if (match) return match;
  }
  return undefined;
};

export const parsePrUrl = (url: string): PrRef => {
  const match = firstMatch(PR_PATTERNS, String(url));
  if (!match) throw usageError(`unrecognized Azure DevOps PR URL: ${url}`);
  const [, org = '', project = '', repo = '', pr = ''] = match;
  const orgUrl = `https://dev.azure.com/${org}`;
  return {
    org,
    project,
    repo,
    pr: Number(pr),
    orgUrl,
    apiBase: `${orgUrl}/${project}/_apis/git/repositories/${repo}/pullRequests/${pr}`,
    webUrl: `${orgUrl}/${project}/_git/${repo}/pullrequest/${pr}`,
  };
};

// PR, query and board URLs without an open work item are rejected: exactly one work item is read.
export const parseWorkItemUrl = (url: string): WorkItemRef => {
  if (firstMatch(PR_PATTERNS, url)) {
    throw usageError(`pull request URL given, a work item URL is required: ${url}`);
  }
  const match = firstMatch(WORK_ITEM_PATTERNS, url);
  if (!match) throw usageError(`unrecognized Azure DevOps work item URL: ${url}`);
  const [, org = '', project = '', id = ''] = match;
  const orgUrl = `https://dev.azure.com/${org}`;
  return {
    org,
    project,
    projectName: decodeURIComponent(project),
    id: Number(id),
    orgUrl,
    webUrl: `${orgUrl}/${project}/_workitems/edit/${id}`,
  };
};

// True when the URL is an https link into the same organization, the only place the token may go.
export const isOrgUrl = (value: string, org: string): boolean => {
  if (!URL.canParse(value)) return false;
  const url = new URL(value);
  if (url.protocol !== 'https:') return false;
  const host = url.hostname.toLowerCase();
  const lowerOrg = org.toLowerCase();
  if (host === 'dev.azure.com') return url.pathname.toLowerCase().startsWith(`/${lowerOrg}/`);
  return host === `${lowerOrg}.visualstudio.com`;
};

export type ProjectRef = {
  org: string;
  // Percent-encoded exactly as it appears in URLs.
  project: string;
  projectName: string;
  orgUrl: string;
  apiBase: string;
  webBase: string;
};

export type RepoRef = ProjectRef & { repo: string };
export type PipelineRef = ProjectRef & { pipelineId: number };
export type RunRef = ProjectRef & { runId: number };

type AdoUrl = { org: string; project: string; tail: string[]; query: URLSearchParams };

// Splits a modern or legacy Azure DevOps https URL (user@ in the host is ignored) into org, project and the rest.
const splitAdoUrl = (value: string): AdoUrl | undefined => {
  if (!URL.canParse(value)) return undefined;
  const url = new URL(value);
  if (url.protocol !== 'https:') return undefined;
  const segments = url.pathname.split('/').filter(Boolean);
  const host = url.hostname.toLowerCase();
  const legacy = /^([^.]+)\.visualstudio\.com$/.exec(host);
  if (host !== 'dev.azure.com' && !legacy) return undefined;
  const org = legacy ? (legacy[1] ?? '') : (segments.shift() ?? '');
  if (segments[0]?.toLowerCase() === 'defaultcollection') segments.shift();
  const project = segments.shift() ?? '';
  if (!org || !project || project.startsWith('_')) return undefined;
  return { org, project, tail: segments, query: url.searchParams };
};

const projectRef = (org: string, project: string): ProjectRef => {
  const orgUrl = `https://dev.azure.com/${org}`;
  return {
    org,
    project,
    projectName: decodeURIComponent(project),
    orgUrl,
    apiBase: `${orgUrl}/${project}/_apis`,
    webBase: `${orgUrl}/${project}`,
  };
};

// Any URL below a project (organization-only URLs are rejected).
export const parseProjectUrl = (url: string): ProjectRef => {
  const parts = splitAdoUrl(String(url));
  if (!parts) throw usageError(`unrecognized Azure DevOps project URL: ${url}`);
  return projectRef(parts.org, parts.project);
};

const SSH_REPO = /^git@ssh\.dev\.azure\.com:v3\/([^/\s]+)\/([^/\s]+)\/([^/\s]+)$/i;

// Web URL (.../_git/<repo>), https clone URL (https://<org>@dev.azure.com/...) or ssh v3 clone URL.
export const parseRepoUrl = (url: string): RepoRef => {
  const value = String(url).trim();
  const ssh = SSH_REPO.exec(value);
  if (ssh) {
    const [, org = '', project = '', repo = ''] = ssh;
    return { ...projectRef(org, encodeURIComponent(decodeURIComponent(project))), repo };
  }
  const parts = splitAdoUrl(value);
  const repo = parts?.tail[0] === '_git' ? parts.tail[1] : undefined;
  if (!parts || !repo) throw usageError(`unrecognized Azure DevOps repository URL: ${url}`);
  return { ...projectRef(parts.org, parts.project), repo };
};

const positiveInt = (value: string | null): number | undefined =>
  value !== null && /^\d+$/.test(value) ? Number(value) : undefined;

// .../_build?definitionId=<id> (also /_build/definition and /_build/latest); a run URL is rejected.
export const parsePipelineUrl = (url: string): PipelineRef => {
  const parts = splitAdoUrl(String(url));
  const pipelineId =
    parts?.tail[0] === '_build' ? positiveInt(parts.query.get('definitionId')) : undefined;
  if (!parts || pipelineId === undefined) {
    throw usageError(`unrecognized Azure DevOps pipeline URL (needs ?definitionId=<id>): ${url}`);
  }
  if (parts.query.has('buildId')) {
    throw usageError(`run URL given, a pipeline URL is required: ${url}`);
  }
  return { ...projectRef(parts.org, parts.project), pipelineId };
};

// .../_build/results?buildId=<id>
export const parseRunUrl = (url: string): RunRef => {
  const parts = splitAdoUrl(String(url));
  const runId =
    parts?.tail[0] === '_build' && parts.tail[1] === 'results'
      ? positiveInt(parts.query.get('buildId'))
      : undefined;
  if (!parts || runId === undefined) {
    throw usageError(
      `unrecognized Azure DevOps run URL (needs _build/results?buildId=<id>): ${url}`,
    );
  }
  return { ...projectRef(parts.org, parts.project), runId };
};
