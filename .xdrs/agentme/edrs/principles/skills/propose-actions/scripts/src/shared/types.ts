import type { Action, FindingRef, Severity, Urgency } from './skill-commons';
import type { WordCapName } from './constants';

// A finding is `now` when its days to the target date are at most now_days, `then` when at most
// then_days, otherwise `later`; no_date is the urgency of a finding without a target date.
export type UrgencyRule = { now_days: number; then_days: number; no_date: Urgency };
export type UrgencyRules = Record<Severity, UrgencyRule>;

export type Config = {
  cluster_by: string[];
  // null: each severity uses its own default window; a number is the then_days of every severity.
  urgency_days: number | null;
  urgency_rules: UrgencyRules;
  detail_top: number;
  max_rows: number;
  // null: no cap on the effort of an action.
  max_effort_days: number | null;
  word_caps: Record<WordCapName, number>;
  sensitive_types: string[];
  how_to_sources: string[];
  // Group of the actions without a support group.
  fallback_group: string;
  // Notice shown under the title of chat.md and actions.md.
  disclaimer: string;
  // Placeholders of one cluster are split when their target dates are further apart than this.
  placeholder_spread_days: number;
};

export type CandidateFinding = {
  producer: string;
  key: string;
  title: string;
  source_file: string;
  severity: Severity;
  status: string;
  urgency: Urgency;
  cluster: string;
  support_group?: string;
  type?: string;
  resource?: string;
  target_date?: string;
  target_source?: string;
  target_link?: string;
  number?: string | number;
  state?: string;
  members?: { key: string; title: string; url?: string }[];
  url?: string;
  system?: string;
  description?: string;
  assumed?: string[];
};

export type Cluster = {
  id: string;
  label: string;
  by: Record<string, string>;
  findings: FindingRef[];
  severity: Severity;
  urgency: Urgency;
  rank: number;
  suggested_detail: boolean;
};

export type Candidates = {
  schema_version: number;
  today: string;
  findings_files: { path: string; producer: string; records: number }[];
  pending: CandidateFinding[];
  not_pending: { producer: string; key: string; status: string }[];
  clusters: Cluster[];
  warnings: string[];
  previous_candidate: string | null;
  how_to_sources: string[];
};

export type Analysis = {
  schema_version: number;
  executive_summary?: string;
  actions: Action[];
};
