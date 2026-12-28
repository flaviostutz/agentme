// Vocabulary, fixed values and deny-list of agentme-edr-policy-021.
import type { FieldMeta, FileKind } from './standard-types';

export const SCHEMA_VERSION = 1;
export const FILE_KINDS: readonly FileKind[] = ['findings', 'actions', 'published', 'action-hints'];
export const FIXED_ATTRIBUTES: readonly string[] = ['key', 'title'];

export const SEVERITIES = ['critical', 'high', 'medium', 'low', 'info'] as const;
export const COMPLEXITIES = ['low', 'medium', 'high', 'critical'] as const;
export const FINDING_STATUSES = ['open', 'in_progress', 'resolved', 'closed'] as const;
export const URGENCIES = ['now', 'then', 'later'] as const;
export const PUBLISH_RESULTS = [
  'created',
  'updated',
  'resynced',
  'resolved-commented',
  'skipped',
  'failed',
] as const;

export const HINT_STATUSES = ['fetched', 'pending', 'failed', 'skipped'] as const;
// Caps of the records of an action-hints file (rule 14 of the standard).
export const HINT_CAPS = { facts: 10, tips: 5, links: 10, files: 10, text: 200 } as const;

export const MAX_MEANING_WORDS = 19;
// Longest description of a finding (rule 04 of the standard).
export const FINDING_DESCRIPTION_MAX_WORDS = 200;

export type Shape =
  | 'string'
  | 'string-or-number'
  | 'date'
  | 'integer'
  | 'number'
  | 'boolean'
  | 'strings'
  | 'objects'
  | 'object'
  | { enum: readonly string[] };

export type VocabularyEntry = FieldMeta & { shape: Shape };

const entry = (meaning: string, shape: Shape, sensitive = false): VocabularyEntry => ({
  meaning,
  sensitive,
  shape,
});

const findings: Record<string, VocabularyEntry> = {
  type: entry('Kind of finding, defined by the producer', 'string'),
  number: entry('Identifier of the finding in its source system', 'string-or-number'),
  url: entry('Link to the finding in its source system', 'string'),
  system: entry('Source system the finding was read from', 'string'),
  status: entry('Handling status: open, in_progress, resolved or closed', {
    enum: FINDING_STATUSES,
  }),
  severity: entry('How serious the finding is, set by the producer', { enum: SEVERITIES }),
  state: entry('Status text as the source system names it', 'string'),
  target_date: entry('Date by which the finding must be fixed', 'date'),
  target_source: entry('Where the target date comes from, such as a policy', 'string'),
  target_link: entry('Link to the policy that sets the target date', 'string'),
  resource: entry('Resource, component or file the finding is about', 'string'),
  description: entry('Short description of what is wrong', 'string'),
  support_group: entry('Team that must fix the finding', 'string'),
  members: entry('Grouped items, each with key, title and optionally url', 'objects'),
  details: entry('Full text of the source record, notes and attachment paths', 'string', true),
  assumed: entry('Attribute paths whose value was assumed, not read', 'strings'),
};

const actions: Record<string, VocabularyEntry> = {
  support_group: entry('Team that does the action', 'string'),
  team_status: entry('Whether the team is known or proposed (invented, never published)', {
    enum: ['known', 'proposed'],
  }),
  executive_summary: entry('Short summary for managers', 'string'),
  details: entry('What, risk, needs and done-when of the action in one short paragraph', 'string'),
  kind: entry(
    'Kind of action: fix, monitor (check of a fix done by another team) or research',
    'string',
  ),
  findings: entry('Findings closed by this action, by producer and key', 'objects'),
  description: entry('Numbered steps with the values and snippets to apply', 'string'),
  affected_elements: entry('Elements changed, with where, change and source', 'objects'),
  how_to_guides: entry('Guides to follow, with label, url and use', 'objects'),
  how_to_test: entry('How to check that the action worked', 'string'),
  sources: entry('Links behind each statement of the action, by where it is stated', 'objects'),
  context_map: entry(
    'Researched context: component, architecture, references, teams, work split and sources checked',
    'object',
  ),
  team_request: entry(
    'How to ask another team for its fix, with the sources of the instructions',
    'objects',
  ),
  grounding: entry('Level and reasoning of the sources behind the fix', 'object'),
  resources: entry('Resources the action touches', 'strings'),
  root_cause: entry('Common root cause of the findings', 'string'),
  grouping_reasoning: entry('Why these findings are one action', 'string'),
  can_team_do_it: entry('Whether the team can do it alone and what it needs', 'string'),
  doubts: entry('Open doubts about the proposal', 'strings'),
  not_available: entry('Information the analysis could not find', 'strings'),
  effort_days: entry('Estimated effort in days', 'number'),
  effort_assumptions: entry('Assumptions behind the effort estimate', 'string'),
  effort_confidence: entry('Confidence of the effort estimate', {
    enum: ['low', 'medium', 'high'],
  }),
  complexity: entry('How hard it is and how bad a mistake would be: low to critical', {
    enum: COMPLEXITIES,
  }),
  complexity_reasoning: entry('Why the complexity was rated so', 'string'),
  complexity_confidence: entry('Confidence of the complexity rating', {
    enum: ['low', 'medium', 'high'],
  }),
  depends_on: entry('Keys of the actions that must be done first', 'strings'),
  depends_reason: entry('Why the dependency exists', 'string'),
  unblocks: entry('Keys of actions of other groups that this action unblocks', 'strings'),
  raised_from: entry('Key of the action whose urgency raised the urgency of this one', 'string'),
  related: entry('Keys of related actions', 'strings'),
  severity: entry('Highest severity of the findings of the action', { enum: SEVERITIES }),
  urgency: entry('When to do it: now, then or later', { enum: URGENCIES }),
  target: entry('Target date with days, source and policy link', 'object'),
  sensitive: entry('True when a covered finding is of a sensitive type', 'boolean'),
  change: entry('Change against the previous plan: new, unchanged or changed', {
    enum: ['new', 'unchanged', 'changed'],
  }),
  changelog: entry('Lines describing what changed against the previous plan', 'strings'),
  clues: entry('Internal notes used while analysing, never published', 'string', true),
  notes: entry('Free notes of the analysis, never published', 'string', true),
  assumed: entry('Attribute paths whose value was assumed, not read', 'strings'),
};

const published: Record<string, VocabularyEntry> = {
  work_item_id: entry('Id of the work item created for the action', 'integer'),
  rev: entry('Revision of the work item at the last write', 'integer'),
  url: entry('Link to the work item', 'string'),
  backlog_url: entry('Link to the backlog the work item belongs to', 'string'),
  result: entry('What the last publish did with the action', { enum: PUBLISH_RESULTS }),
  error: entry('Error text when the last publish failed', 'string'),
};

const hints: Record<string, VocabularyEntry> = {
  status: entry('Whether the hints were fetched, are pending, failed or were skipped', {
    enum: HINT_STATUSES,
  }),
  reason: entry('Why the hints failed or were skipped', 'string'),
  facts: entry('Up to 10 values read from the source, 200 characters each', 'strings'),
  tips: entry('Up to 5 suggestions for the analysis, 200 characters each', 'strings'),
  links: entry('Up to 10 URLs of material about the finding', 'strings'),
  files: entry('Up to 10 paths of long texts such as extracted attachments', 'strings', true),
};

export const VOCABULARY: Record<FileKind, Record<string, VocabularyEntry>> = {
  findings,
  actions,
  published,
  'action-hints': hints,
};

// Attribute names that are never published, whatever field_meta says (defence in depth).
export const DENY_LIST: readonly string[] = [
  'clues',
  'notes',
  'assigned',
  'assigned_to',
  'assignee',
  'person',
  'persons',
  'people',
  'owner_name',
  'author',
  'reporter',
  'email',
  'phone',
];
