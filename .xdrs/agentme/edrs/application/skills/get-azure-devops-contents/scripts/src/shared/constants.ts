// Azure DevOps' well-known, tenant-agnostic AAD resource id; always passed to `az rest`.
export const ADO_RESOURCE = '499b84ac-1321-427f-aa17-267ca6975798';
export const API_VERSION = '7.1';
// The work item comments API is still a preview in 7.1.
export const COMMENTS_API_VERSION = '7.1-preview.4';
export const MAX_ATTACHMENT_BYTES = 10 * 1024 * 1024;
export const MAX_ATTACHMENTS = 20;
export const DEFAULT_RUNS = 20;
// Each listed run costs one extra timeline request, so the cap bounds the run time under the 2 req/s fair-use cap.
export const MAX_RUNS = 200;
export const DEFAULT_SEARCH_LIMIT = 100;
export const MAX_LOGS = 50;
export const MAX_LOG_BYTES = 10 * 1024 * 1024;
export const DEFAULT_EXCERPT_LINES = 200;
export const MAX_EXCERPT_LINES = 5000;
export const MAX_REPO_FILE_BYTES = 10 * 1024 * 1024;
// Tags per page of the refs API; tags-list follows the continuation token for more.
export const TAGS_PAGE_SIZE = 1000;
export const MIN_COMMIT_PREFIX = 7;
export const DEFAULT_RECORDS = 20;
export const MAX_RECORDS = 200;
// Size of the single page requested when listing environments (the server paginates through a response header that `az rest` hides).
export const MAX_ENVIRONMENTS = 1000;
export const DEFAULT_WORK_ITEMS = 200;
// Each 200 work items cost one extra request, so the cap bounds the run time under the 2 req/s fair-use cap.
export const MAX_WORK_ITEMS = 1000;
export const WORK_ITEMS_BATCH = 200;
export const MAX_SINCE_DAYS = 365;
export const DEFAULT_SINCE_DAYS = 30;
