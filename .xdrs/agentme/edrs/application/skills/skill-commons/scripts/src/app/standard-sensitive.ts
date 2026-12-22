// Sensitive attributes, deny-list and publishing safety (agentme-edr-policy-021 rule 08).
import type { FieldMeta, StandardFile, StandardRecord } from '../shared/standard-types';
import { DENY_LIST, FIXED_ATTRIBUTES } from '../shared/standard-vocabulary';

const segmentsOf = (path: string): string[] =>
  path.split('.').map((segment) => segment.replace(/\[\]$/, '').toLowerCase());

export const isDeniedPath = (path: string): boolean =>
  segmentsOf(path).some((segment) => DENY_LIST.includes(segment));

// The path, then its ancestors: `a[].b` is followed by `a[]` and `a`.
const ancestorsOf = (path: string): string[] => {
  if (path === '') return [];
  if (path.endsWith('[]')) return [path, ...ancestorsOf(path.slice(0, -2))];
  const dot = path.lastIndexOf('.');
  return dot === -1 ? [path] : [path, ...ancestorsOf(path.slice(0, dot))];
};

// A path without any field_meta entry on it or on an ancestor counts as sensitive.
export const isSensitivePath = (fieldMeta: Record<string, FieldMeta>, path: string): boolean => {
  const found = ancestorsOf(path).find((candidate) => candidate in fieldMeta);
  return found === undefined ? true : fieldMeta[found].sensitive;
};

export const isUnsafePath = (fieldMeta: Record<string, FieldMeta>, path: string): boolean =>
  isDeniedPath(path) || isSensitivePath(fieldMeta, path);

export type RedactedRecord = { attributes: Record<string, unknown>; omitted: string[] };

const filterValue = (
  value: unknown,
  path: string,
  fieldMeta: Record<string, FieldMeta>,
  omitted: string[],
): unknown => {
  if (Array.isArray(value)) {
    return value.map((item) => filterValue(item, `${path}[]`, fieldMeta, omitted));
  }
  if (typeof value !== 'object' || value === null) return value;
  return Object.fromEntries(
    Object.entries(value).flatMap(([name, child]) => {
      const childPath = `${path}.${name}`;
      if (isUnsafePath(fieldMeta, childPath)) {
        omitted.push(childPath);
        return [];
      }
      return [[name, filterValue(child, childPath, fieldMeta, omitted)]];
    }),
  );
};

// The record without sensitive and deny-listed attributes; `key` and `title` always stay.
export const redactRecord = (file: StandardFile, record: StandardRecord): RedactedRecord => {
  const omitted: string[] = [];
  const attributes = Object.fromEntries(
    Object.entries(record).flatMap(([name, value]) => {
      if (FIXED_ATTRIBUTES.includes(name)) return [[name, value]];
      if (isUnsafePath(file.field_meta, name)) {
        omitted.push(name);
        return [];
      }
      return [[name, filterValue(value, name, file.field_meta, omitted)]];
    }),
  );
  return { attributes, omitted };
};
