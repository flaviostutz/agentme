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

export type ProjectRef = {
  orgUrl: string;
  // Percent-encoded exactly as it appears in URLs.
  project: string;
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

const PROJECT_PATTERNS = [
  /^https:\/\/dev\.azure\.com\/([^/\s]+)\/([^/\s?#]+)\/?(?:[?#].*)?$/i,
  /^https:\/\/([^./\s]+)\.visualstudio\.com\/([^/\s?#]+)\/?(?:[?#].*)?$/i,
];

// Organization and project of a project URL such as https://dev.azure.com/<org>/<project>.
export const parseProjectUrl = (url: string): ProjectRef => {
  const match = firstMatch(PROJECT_PATTERNS, String(url));
  if (!match) throw usageError(`unrecognized Azure DevOps project URL: ${url}`);
  const [, org = '', project = ''] = match;
  return { orgUrl: `https://dev.azure.com/${org}`, project };
};
