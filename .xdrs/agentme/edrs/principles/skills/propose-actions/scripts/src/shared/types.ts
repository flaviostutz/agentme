import type { Action, FindingRef, Urgency } from './skill-commons';
import type { WordCapName } from './constants';

export type Config = {
  cluster_by: string[];
  urgency_days: number;
  detail_top: number;
  max_rows: number;
  // null: no cap on the effort of an action.
  max_effort_days: number | null;
  word_caps: Record<WordCapName, number>;
  sensitive_types: string[];
  how_to_sources: string[];
};

export type CandidateFinding = {
  producer: string;
  key: string;
  title: string;
  source_file: string;
  severity: string;
  status: string;
  urgency: Urgency;
  cluster: string;
  support_group?: string;
  type?: string;
  resource?: string;
  target_date?: string;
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
