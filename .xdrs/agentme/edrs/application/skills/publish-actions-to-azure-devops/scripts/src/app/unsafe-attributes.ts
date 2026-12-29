import { FIXED_ATTRIBUTES, isUnsafePath } from '../shared/skill-commons';
import type { StandardFile } from '../shared/skill-commons';

// Paths of a payload that must not be published; empty means safe.
export const findUnsafeAttributes = (
  file: StandardFile,
  payload: Record<string, unknown>,
): string[] => {
  const collect = (value: unknown, path: string): string[] => {
    if (Array.isArray(value)) return value.flatMap((item) => collect(item, `${path}[]`));
    if (typeof value !== 'object' || value === null) return [];
    return Object.entries(value).flatMap(([name, child]) => {
      const childPath = path === '' ? name : `${path}.${name}`;
      if (path === '' && FIXED_ATTRIBUTES.includes(name)) return [];
      return isUnsafePath(file.field_meta, childPath) ? [childPath] : collect(child, childPath);
    });
  };
  return collect(payload, '');
};
