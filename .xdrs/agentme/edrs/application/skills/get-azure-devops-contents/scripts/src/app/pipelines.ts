import type { AzPort } from './ports';
import { restGet } from './rest';
import type { ProjectRef } from './urls';

export type TimelineRecord = {
  id: string;
  parentId?: string | null;
  type: string;
  name: string;
  identifier?: string | null;
  state?: string;
  result?: string | null;
  order?: number;
  startTime?: string | null;
  finishTime?: string | null;
  attempt?: number;
  log?: { id: number } | null;
  errorCount?: number;
  warningCount?: number;
};

export type Stage = {
  name: string;
  identifier: string | null;
  state: string | null;
  result: string | null;
};

type VariableMap = Record<string, { value?: string; isSecret?: boolean; allowOverride?: boolean }>;

export const readTimeline = async (
  az: AzPort,
  ref: ProjectRef,
  runId: number,
): Promise<TimelineRecord[]> => {
  const timeline = await restGet<{ records?: TimelineRecord[] }>(
    az,
    `${ref.apiBase}/build/builds/${runId}/timeline`,
  );
  return timeline.records ?? [];
};

export const stagesOf = (records: readonly TimelineRecord[]): Stage[] =>
  records
    .filter((record) => record.type === 'Stage')
    .toSorted((a, b) => (a.order ?? 0) - (b.order ?? 0))
    .map((record) => ({
      name: record.name,
      identifier: record.identifier ?? null,
      state: record.state ?? null,
      result: record.result ?? null,
    }));

// Depth-first order of the timeline tree (stage, its jobs, their tasks), siblings by `order`.
export const treeOrder = (records: readonly TimelineRecord[]): TimelineRecord[] => {
  const ids = new Set(records.map((record) => record.id));
  const children = new Map<string | undefined, TimelineRecord[]>();
  for (const record of records) {
    const key = record.parentId && ids.has(record.parentId) ? record.parentId : undefined;
    children.set(key, [...(children.get(key) ?? []), record]);
  }
  const ordered: TimelineRecord[] = [];
  const walk = (parent: string | undefined): void => {
    const siblings = (children.get(parent) ?? []).toSorted(
      (a, b) => (a.order ?? 0) - (b.order ?? 0),
    );
    for (const record of siblings) {
      ordered.push(record);
      walk(record.id);
    }
  };
  walk(undefined);
  return ordered;
};

// Name of the nearest Stage at or above a record.
export const stageNameOf = (
  record: TimelineRecord,
  byId: ReadonlyMap<string, TimelineRecord>,
): string | null => {
  let current: TimelineRecord | undefined = record;
  for (let depth = 0; current && depth < 10; depth += 1) {
    if (current.type === 'Stage') return current.name;
    current = current.parentId ? byId.get(current.parentId) : undefined;
  }
  return null;
};

export const runWebUrl = (ref: ProjectRef, runId: number): string =>
  `${ref.webBase}/_build/results?buildId=${runId}`;

export const pipelineWebUrl = (ref: ProjectRef, pipelineId: number): string =>
  `${ref.webBase}/_build?definitionId=${pipelineId}`;

// Missing API fields print as null so every output has the same keys.
export const nn = <T>(value: T | null | undefined): T | null => value ?? null;

export const displayName = (value: unknown): string | null => {
  const found = value as { displayName?: string } | undefined;
  return found?.displayName ?? null;
};

// A secret never prints a value, even when the API returned one.
export const variablesOf = (
  variables: VariableMap | undefined,
): { name: string; value: string | null; isSecret: boolean; allowOverride: boolean }[] =>
  Object.entries(variables ?? {}).map(([name, variable]) => ({
    name,
    value: variable.isSecret === true ? null : (variable.value ?? null),
    isSecret: variable.isSecret === true,
    allowOverride: variable.allowOverride === true,
  }));

export const errorText = (error: unknown): string => {
  const { stderr } = error as { stderr?: string };
  return String(stderr ?? (error as Error).message)
    .trim()
    .slice(0, 200);
};
