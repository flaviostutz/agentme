import type { Finding, FindingRef, Urgency } from '../shared/skill-commons';
import type { Cluster } from '../shared/types';

import { highestSeverity, mostUrgent, SEVERITY_RANK, URGENCY_RANK } from './standard-rules';

export type ClusterItem = { ref: FindingRef; record: Finding; urgency: Urgency };

const slug = (text: string): string =>
  text
    .toLowerCase()
    .replaceAll(/[^a-z0-9]+/g, '-')
    .replaceAll(/^-+|-+$/g, '')
    .slice(0, 48);

const valueOf = (record: Finding, attribute: string): string => {
  const value = record[attribute];
  return typeof value === 'string' || typeof value === 'number' ? String(value) : '-';
};

const labelOf = (by: Record<string, string>): string => {
  const parts = Object.values(by).filter((value) => value !== '-');
  return parts.length === 0 ? 'all findings' : parts.join(' / ');
};

const uniqueId = (base: string, used: Set<string>): string => {
  const next = (n: number): string => (used.has(`${base}-${n}`) ? next(n + 1) : `${base}-${n}`);
  return used.has(base) ? next(2) : base;
};

// Candidate groups of findings with the same values in the `clusterBy` attributes. A cluster is a
// starting point: the analysis merges or splits it by judgement. Most urgent first, then most severe, then bigger,
// then the nearest date; the first `detailTop` are suggested for detail.
export const buildClusters = (
  items: readonly ClusterItem[],
  clusterBy: readonly string[],
  detailTop: number,
): { clusters: Cluster[]; clusterOf: Map<string, string> } => {
  const groups = new Map<string, ClusterItem[]>();
  for (const item of items) {
    const by = clusterBy.map((attribute) => valueOf(item.record, attribute));
    groups.set(JSON.stringify(by), [...(groups.get(JSON.stringify(by)) ?? []), item]);
  }
  const used = new Set<string>();
  const unranked = [...groups.entries()].map(([encoded, members]) => {
    const values = JSON.parse(encoded) as string[];
    const by = Object.fromEntries(clusterBy.map((attribute, index) => [attribute, values[index]]));
    const id = uniqueId(slug(values.join('-')) || 'cluster', used);
    used.add(id);
    const dates = members.flatMap((member) =>
      typeof member.record.target_date === 'string' ? [member.record.target_date] : [],
    );
    return {
      id,
      label: labelOf(by),
      by,
      members,
      severity: highestSeverity(members.map((member) => member.record.severity)),
      urgency: mostUrgent(members.map((member) => member.urgency)),
      date: [...dates].sort()[0] ?? '9999-12-31',
    };
  });
  const ranked = [...unranked].sort(
    (a, b) =>
      URGENCY_RANK[a.urgency] - URGENCY_RANK[b.urgency] ||
      SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity] ||
      b.members.length - a.members.length ||
      a.date.localeCompare(b.date) ||
      a.id.localeCompare(b.id),
  );
  const clusters = ranked.map((group, index): Cluster => ({
    id: group.id,
    label: group.label,
    by: group.by,
    findings: group.members.map((member) => member.ref),
    severity: group.severity,
    urgency: group.urgency,
    rank: index + 1,
    suggested_detail: index < detailTop,
  }));
  const clusterOf = new Map(
    clusters.flatMap((cluster) =>
      cluster.findings.map((ref) => [`${ref.producer}:${ref.key}`, cluster.id] as const),
    ),
  );
  return { clusters, clusterOf };
};
