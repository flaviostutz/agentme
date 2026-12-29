// Types of the findings, actions, published and action-hints files of agentme-edr-policy-021.

export type FileKind = 'findings' | 'actions' | 'published' | 'action-hints';

export type Severity = 'critical' | 'high' | 'medium' | 'low' | 'info';
export type FindingStatus = 'open' | 'in_progress' | 'resolved' | 'closed';
export type Urgency = 'now' | 'then' | 'later';
export type PublishResult =
  'created' | 'updated' | 'resynced' | 'resolved-commented' | 'skipped' | 'failed';

export type FieldMeta = { meaning: string; sensitive: boolean };

// The two fixed attributes; every other attribute is explained by `field_meta`.
export type StandardRecord = {
  key: string;
  title: string;
  [attribute: string]: unknown;
};

export type FindingRef = { producer: string; key: string };

export type Finding = StandardRecord & {
  type?: string;
  number?: string | number;
  url?: string;
  system?: string;
  status?: FindingStatus;
  severity?: Severity;
  state?: string;
  target_date?: string;
  target_source?: string;
  target_link?: string;
  resource?: string;
  description?: string;
  support_group?: string;
  members?: { key: string; title: string; url?: string }[];
  details?: string;
  assumed?: string[];
};

export type TeamRole = 'owner' | 'contributor' | 'consulted' | 'informed';
export type ProcessKind = 'review' | 'intake' | 'approval' | 'policy';

// Context researched for an action; `provides` and `processes` are 'not_available' when nothing is documented.
export type ContextMap = {
  component: string;
  architecture: string;
  // Links behind the component and the architecture text.
  sources?: string[];
  references: { kind: string; label: string; url: string; applies: string }[];
  teams: {
    name: string;
    role: TeamRole;
    status?: 'known' | 'proposed';
    source?: string;
    provides?: { service: string; source: string }[] | 'not_available';
  }[];
  processes:
    | { team: string; step: string; kind: ProcessKind; before: string; source: string }[]
    | 'not_available';
  work_split?: { team: string; work: string; based_on: string; impact: 'core' | 'supporting' }[];
  verified_against: string[];
};

// How a monitor asks another team for its fix; `found: false` carries no contact text.
export type TeamRequest = {
  team: string;
  found: boolean;
  how_to_ask?: string;
  channel?: string;
  required_info?: string;
  sources: string[];
};

// Links behind one statement of an action; `on` names it: `description.<step>`, `how_to_test`,
// `grounding`, `root_cause`, `grouping_reasoning`, `can_team_do_it`, `depends_reason`, `doubts.<n>` or `not_available.<n>`.
export type ActionSource = { on: string; links: string[] };

export type Action = StandardRecord & {
  support_group?: string;
  team_status?: 'known' | 'proposed';
  executive_summary?: string;
  details?: string;
  kind?: string;
  findings: FindingRef[];
  description?: string;
  affected_elements?: {
    element: string;
    where?: string;
    findings?: string[];
    change?: string;
    source?: string;
  }[];
  how_to_guides?: { label: string; url: string; use?: string }[];
  how_to_test?: string;
  sources?: ActionSource[];
  context_map?: ContextMap;
  team_request?: TeamRequest[];
  grounding?: { level: 'grounded' | 'partial' | 'needs_research'; reasoning?: string };
  resources?: string[];
  root_cause?: string;
  grouping_reasoning?: string;
  can_team_do_it?: string;
  doubts?: string[];
  not_available?: string[];
  effort_days?: number;
  effort_assumptions?: string;
  effort_confidence?: 'low' | 'medium' | 'high';
  complexity?: 'low' | 'medium' | 'high' | 'critical';
  complexity_reasoning?: string;
  complexity_confidence?: 'low' | 'medium' | 'high';
  depends_on?: string[];
  depends_reason?: string;
  unblocks?: string[];
  raised_from?: string;
  related?: string[];
  severity?: Severity;
  urgency?: Urgency;
  target?: { date?: string; days?: number; source?: string; policy_link?: string };
  sensitive?: boolean;
  change?: 'new' | 'unchanged' | 'changed';
  changelog?: string[];
  clues?: string;
  notes?: string;
  assumed?: string[];
};

export type Published = StandardRecord & {
  work_item_id?: number;
  rev?: number;
  url?: string;
  backlog_url?: string;
  result?: PublishResult;
  error?: string;
};

export type HintStatus = 'fetched' | 'pending' | 'failed' | 'skipped';

// Prepared data of one finding; `key` is `<producer>:<finding key>` (rule 14 of the standard).
export type ActionHint = StandardRecord & {
  status: HintStatus;
  reason?: string;
  facts?: string[];
  tips?: string[];
  links?: string[];
  files?: string[];
};

// How a hints provider is run; `command` is a template such as `fetch-hints --out-dir <run-dir> --keys <key,key>`.
export type HintProvider = { skill: string; command: string };

export type StandardFile<R extends StandardRecord = StandardRecord> = {
  schema_version: number;
  kind: FileKind;
  generator: string;
  generated_at: string;
  scope: Record<string, unknown>;
  required: string[];
  warnings: string[];
  field_meta: Record<string, FieldMeta>;
  // Only in action-hints files.
  provider?: HintProvider;
  records: R[];
};

export type FindingsFile = StandardFile<Finding>;
export type ActionsFile = StandardFile<Action>;
export type PublishedFile = StandardFile<Published>;
export type ActionHintsFile = StandardFile<ActionHint>;

export type ValidationIssue = {
  file: string;
  // Key of the record the issue is about; absent for envelope issues.
  key?: string;
  path?: string;
  message: string;
};
